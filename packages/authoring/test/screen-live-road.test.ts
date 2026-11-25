/**
 * The road between the painter and the app that runs: answers in any
 * order, a run of the app started again, and the pace of the page's
 * questions with a clock the test moves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVE_MS, ASLEEP_POLL_MS, CALL_WAIT_MS, FAST_POLL_MS, PAUSE_CHECK_MS, SIGHT_WAIT_MS, SLOW_POLL_MS } from '../src/screen/live.ts';
import type { Sent } from './screen-frame-fakes.ts';
import { argsOf, asleep, livePage, pass, running, tree } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';

/** The page showing the app that runs, at revision `revision` of run `e1`, with every call it made so far answered. */
async function live(t: { after(fn: () => Promise<void>): void }, revision = 1): Promise<LivePage & { answered: Set<unknown>; open(): Sent[] }> {
  const p = await livePage(t);
  const answered = new Set<unknown>();
  const open = (): Sent[] => p.calls().filter((c) => !answered.has(c.id));
  const first = p.calls()[0]!;
  answered.add(first.id);
  p.answer(first.id, running({ tree: tree(revision) }));
  await pass(p, 20);
  for (const c of open()) {
    answered.add(c.id);
    const id = JSON.parse(String(argsOf(c).message ?? '{}')).id;
    p.answer(c.id, running(typeof id === 'number' ? { id, result: { ok: true } } : {}));
  }
  await pass(p);
  return Object.assign(p, { answered, open });
}

const polls = (p: LivePage): Sent[] => p.callsOf('app_view').filter((c) => argsOf(c).message === undefined);

test('answers that come back out of order: each result reaches its request, and an older tree never follows a newer one', async (t) => {
  const p = await live(t, 1);
  const session = p.screen.live!.session!;
  const a = session.event('/a', 'press');
  const b = session.event('/b', 'press');
  await pass(p);
  const [ca, cb] = p.open();
  assert.ok(ca && cb, 'both presses went out at once');
  const ida = JSON.parse(String(argsOf(ca).message)).id as number;
  const idb = JSON.parse(String(argsOf(cb).message)).id as number;
  // The second is answered first, with the newer tree.
  p.answered.add(cb.id);
  p.answer(cb.id, running({ id: idb, result: { ok: true }, tree: tree(3, null, 'After b') }));
  await pass(p);
  assert.equal((await b).ok, true);
  assert.equal(p.screen.live!.revision, 3);
  p.answered.add(ca.id);
  p.answer(ca.id, running({ id: ida, result: { ok: false, error: { code: 'action.failed', message: 'no' } }, tree: tree(2, null, 'After a') }));
  await pass(p);
  const ra = await a;
  assert.equal(ra.ok, false);
  assert.equal(ra.ok ? '' : ra.error.message, 'no');
  assert.equal(p.screen.live!.revision, 3, 'the older tree is dropped');
  assert.equal(session.current().revision, 3);
  assert.equal(session.current().views[0]?.title, 'After b');
  // The next call says which tree the page holds.
  const c = session.event('/c', 'press');
  await pass(p);
  assert.equal(argsOf(p.open().at(-1)).since, 3);
  void c;
});

test('a press goes out at once while a question is in flight, and a press the chat product never answers ends as not reached', async (t) => {
  const p = await live(t, 1);
  await pass(p, FAST_POLL_MS);
  assert.equal(p.open().length, 1, 'a question is in flight');
  const session = p.screen.live!.session!;
  const r = session.event('/a', 'press');
  await pass(p);
  assert.equal(p.open().length, 2, 'the press did not wait for the question');
  await pass(p, CALL_WAIT_MS);
  const result = await r;
  assert.equal(result.ok, false);
});

test('a new run of the app begins a new session, with since -1 and a hello, and answers from the run before are dropped', async (t) => {
  const p = await live(t, 5);
  const before = p.screen.live!.session;
  await pass(p, FAST_POLL_MS);
  const [late] = p.open();
  assert.ok(late);
  // A press whose answer will come from the run before, after the page has left it.
  void before!.event('/x', 'press');
  await pass(p);
  const pressCall = p.open().at(-1)!;
  // The question is answered by the new run.
  p.answered.add(late.id);
  p.answer(late.id, running({ epoch: 'e2', tree: tree(1, null, 'New run') }));
  await pass(p);
  const hello = p.open().find((c) => String(argsOf(c).message ?? '').includes('"hello"'));
  assert.ok(hello, 'the new session says hello');
  assert.equal(argsOf(hello).since, -1);
  assert.notEqual(p.screen.live!.session, before);
  p.answered.add(hello.id);
  p.answer(hello.id, running({ epoch: 'e2', tree: tree(1, null, 'New run') }));
  await pass(p);
  assert.equal(p.screen.live!.revision, 1);
  assert.equal(p.screen.live!.session!.current().views[0]?.title, 'New run');
  // The run before answers late, with a tree of a higher revision: nothing of it is drawn.
  p.answered.add(pressCall.id);
  p.answer(pressCall.id, running({ epoch: 'e1', id: 1, result: { ok: true }, tree: tree(9, null, 'Old run') }));
  await pass(p);
  assert.equal(p.screen.live!.revision, 1);
  assert.equal(p.screen.live!.session!.current().views[0]?.title, 'New run');
});

/** Answers every question as soon as it is asked, for `ms` of the test's clock, a second at a time. */
async function idle(p: LivePage & { answered: Set<unknown>; open(): Sent[] }, ms: number): Promise<void> {
  for (let at = 0; at < ms; at += 100) {
    for (const c of p.open()) {
      p.answered.add(c.id);
      p.answer(c.id, running());
    }
    await pass(p, 100);
  }
}

test('the pace: once a second while something happened in the last two minutes, every five seconds after, and the count in ten idle minutes', async (t) => {
  const p = await live(t, 1);
  const start = polls(p).length;
  await idle(p, 10_000);
  assert.equal(polls(p).length - start, 10, 'ten questions in the first ten seconds');
  await idle(p, ACTIVE_MS);
  const fastEnd = polls(p).length;
  await idle(p, 60_000);
  assert.equal(polls(p).length - fastEnd, 60_000 / SLOW_POLL_MS, 'one question every five seconds once nothing happens');
  // Ten idle minutes from the first tree.
  const q = await live(t, 1);
  const before = polls(q).length;
  await idle(q, 600_000);
  const n = polls(q).length - before;
  assert.equal(n, ACTIVE_MS / FAST_POLL_MS + (600_000 - ACTIVE_MS) / SLOW_POLL_MS);
  assert.equal(n, 216);
});

test('a press or a tree that changed brings the fast pace back at once', async (t) => {
  const p = await live(t, 1);
  await idle(p, ACTIVE_MS + 10_000);
  const slow = polls(p).length;
  await idle(p, 3000);
  assert.ok(polls(p).length - slow <= 1);
  // A question answered with a newer tree is something that happened.
  for (const c of p.open()) {
    p.answered.add(c.id);
    p.answer(c.id, running());
  }
  await pass(p, SLOW_POLL_MS);
  const next = p.open()[0]!;
  p.answered.add(next.id);
  p.answer(next.id, running({ tree: tree(2) }));
  await pass(p);
  const after = polls(p).length;
  await idle(p, 3000);
  assert.equal(polls(p).length - after, 3);
});

test('never while the document is hidden, at once when it is shown again, and at most one question in flight', async (t) => {
  const p = await live(t, 1);
  const doc = p.host.document;
  const setHidden = (h: boolean): void => {
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    doc.dispatchEvent(new p.host.window.Event('visibilitychange') as unknown as Event);
  };
  await idle(p, 2000);
  setHidden(true);
  const hidden = polls(p).length;
  await idle(p, 60_000);
  assert.equal(polls(p).length, hidden, 'no question while hidden');
  setHidden(false);
  await pass(p);
  assert.equal(polls(p).length, hidden + 1, 'a question at once when shown again');
  // That question is not answered: no second one goes out, however long it takes.
  await pass(p, 10_000);
  assert.equal(polls(p).length, hidden + 1);
  // Shown again while it is in flight, the page still does not ask a second time.
  setHidden(true);
  setHidden(false);
  await pass(p, 2000);
  assert.equal(polls(p).length, hidden + 1);
  assert.equal(p.open().length, 1);
});

/** Answers every call still open, for `ms` of the page's clock in steps of a tenth of a second, with `answer`. */
async function idleWith(p: LivePage, answered: Set<unknown>, ms: number, answer: () => Record<string, unknown>): Promise<void> {
  for (let at = 0; at < ms; at += 100) {
    for (const c of p.calls().filter((x) => !answered.has(x.id))) {
      answered.add(c.id);
      p.answer(c.id, answer());
    }
    await pass(p, 100);
  }
}

test('a frame out of view when it starts makes no call, and shows only its strip, until it comes into view', async (t) => {
  const p = await livePage(t, { inView: false });
  await pass(p, 600_000);
  assert.equal(p.calls().length, 0, 'ten minutes out of view: nothing asked, nothing started');
  assert.equal(p.screen.chrome.region.textContent, '', 'nothing in the place of the app');
  assert.equal(p.screen.chrome.caption.hidden, false, 'the strip is shown');
  assert.equal(p.apps.length, 0, 'no preview either');
  p.host.setInView(true);
  await pass(p);
  const first = p.calls();
  assert.equal(first.length, 1);
  assert.equal(argsOf(first[0]).start, true, 'the first call, which may start the app');
});

test('a page in a hidden document whose observer says nothing does not take itself as seen: shown, the observer has its wait again, and out of view means no call', async (t) => {
  const p = await livePage(t, { hidden: true, observer: 'silent' });
  await pass(p, SIGHT_WAIT_MS * 10);
  assert.equal(p.calls().length, 0, 'nothing asked while hidden');
  p.host.setHidden(false);
  p.host.setInView(false);
  await pass(p, SIGHT_WAIT_MS * 10);
  assert.equal(p.calls().length, 0, 'shown, but the frame is out of view');
  p.host.setInView(true);
  await pass(p);
  assert.equal(p.calls().length, 1);
  assert.equal(argsOf(p.calls()[0]).start, true, 'the first call');
});

test('a page in a hidden document whose observer never says anything waits once it is shown, and the wait counts only while it is visible', async (t) => {
  const p = await livePage(t, { hidden: true, observer: 'silent' });
  await pass(p, SIGHT_WAIT_MS * 10);
  p.host.setHidden(false);
  await pass(p, SIGHT_WAIT_MS - 100);
  // Hidden again before the wait is over, then shown: the wait starts again.
  p.host.setHidden(true);
  await pass(p, SIGHT_WAIT_MS * 3);
  p.host.setHidden(false);
  await pass(p, SIGHT_WAIT_MS - 100);
  assert.equal(p.calls().length, 0, 'not yet a whole wait while visible');
  await pass(p, 200);
  assert.equal(p.calls().length, 1, 'the observer said nothing for a whole wait while visible');
});

test('the person\'s own press or keystroke in a frame the observer says is out of view counts as in view; one the page made does not', async (t) => {
  for (const type of ['pointerdown', 'keydown'] as const) {
    const p = await livePage(t, { inView: false });
    await pass(p, 2000);
    const w = p.host.window;
    (w.document.body as unknown as EventTarget).dispatchEvent(new w.Event(type, { bubbles: true }) as unknown as Event);
    await pass(p);
    assert.equal(p.calls().length, 0, `${type} the page made`);
    const own = new w.Event(type, { bubbles: true }) as unknown as Event;
    Object.defineProperty(own, 'isTrusted', { value: true });
    (w.document.body as unknown as EventTarget).dispatchEvent(own);
    await pass(p);
    assert.equal(p.calls().length, 1, type);
  }
});

test('a frame that goes out of view stops asking, and asks at once when it comes back', async (t) => {
  const p = await live(t, 1);
  await idle(p, 3000);
  p.host.setInView(false);
  await pass(p);
  const before = polls(p).length;
  await idle(p, 600_000);
  assert.equal(polls(p).length, before, 'ten minutes out of view: nothing asked');
  p.host.setInView(true);
  await pass(p);
  assert.equal(polls(p).length, before + 1, 'asked at once');
});

test('a paused app is asked about every thirty seconds', async (t) => {
  const p = await livePage(t);
  const answered = new Set<unknown>();
  const c0 = p.calls()[0]!;
  answered.add(c0.id);
  p.answer(c0.id, running({ tree: tree(1) }));
  await pass(p, 20);
  // The first answer that says paused is asked again after a second; the second shows the pause.
  await idleWith(p, answered, 1000 + PAUSE_CHECK_MS + 500, () => asleep());
  assert.equal(p.screen.live!.shows, 'paused');
  const before = polls(p).length;
  await idleWith(p, answered, 600_000, () => asleep());
  assert.equal(polls(p).length - before, 600_000 / ASLEEP_POLL_MS);
});

test('the count of calls in ten idle minutes: in view, out of view, started out of view, paused', async (t) => {
  const counts: Record<string, number> = {};
  const inView = await live(t, 1);
  let before = inView.calls().length;
  await idle(inView, 600_000);
  counts['in view'] = inView.calls().length - before;
  const out = await live(t, 1);
  out.host.setInView(false);
  await pass(out);
  before = out.calls().length;
  await idle(out, 600_000);
  counts['out of view'] = out.calls().length - before;
  const never = await livePage(t, { inView: false });
  await pass(never, 600_000);
  counts['started out of view'] = never.calls().length;
  const paused = await livePage(t);
  const answered = new Set<unknown>();
  answered.add(paused.calls()[0]!.id);
  paused.answer(paused.calls()[0]!.id, running({ tree: tree(1) }));
  await pass(paused, 20);
  await idleWith(paused, answered, 1000, () => asleep());
  before = paused.calls().length;
  await idleWith(paused, answered, 600_000, () => asleep());
  counts['paused'] = paused.calls().length - before;
  console.log(`calls in ten idle minutes: ${JSON.stringify(counts)}`);
  assert.deepEqual(counts, { 'in view': 216, 'out of view': 0, 'started out of view': 0, paused: 20 });
});

test('a page torn down while it waits to be seen settles at once and makes no call', async (t) => {
  const p = await livePage(t, { inView: false });
  await pass(p, 100);
  p.host.deliver({ jsonrpc: '2.0', id: 'td-1', method: 'ui/resource-teardown', params: {} });
  await pass(p, 100);
  assert.ok(p.host.sent.some((m) => m.id === 'td-1' && m.result !== undefined), 'the teardown was answered');
  p.host.setInView(true);
  await pass(p);
  assert.equal(p.calls().length, 0);
});
