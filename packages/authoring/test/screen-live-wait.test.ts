/**
 * The page's questions that may wait at the tools, with a clock the test
 * moves: at the fast pace each question says it may wait, and the next goes
 * out as soon as one is answered; at the slow pace and while the app is
 * paused nothing changes. Where the chat product does not let a call wait
 * (a held call fails, the tools refuse it, answers keep coming back early
 * with nothing new, or a press is refused at once beside a held call), the
 * page asks once a second from then on and says nothing of it, and a press
 * refused so is sent again once the question was answered.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVE_MS, EARLY_ANSWERS, FAST_POLL_MS, HELD_QUESTION_MS, SLOW_POLL_MS } from '../src/screen/live.ts';
import type { Sent } from './screen-frame-fakes.ts';
import { argsOf, livePage, pass, refused, running, tree } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';

type Page = LivePage & { answered: Set<unknown>; open(): Sent[] };

/** The page showing the app that runs, at revision 1, with every call it made so far answered. */
async function live(t: { after(fn: () => Promise<void>): void }): Promise<Page> {
  const p = await livePage(t);
  const answered = new Set<unknown>();
  const open = (): Sent[] => p.calls().filter((c) => !answered.has(c.id));
  const first = p.calls()[0]!;
  answered.add(first.id);
  p.answer(first.id, running({ tree: tree(1) }));
  await pass(p, 20);
  for (const c of open()) {
    answered.add(c.id);
    const id = JSON.parse(String(argsOf(c).message ?? '{}')).id;
    p.answer(c.id, running(typeof id === 'number' ? { id, result: { ok: true } } : {}));
  }
  await pass(p);
  return Object.assign(p, { answered, open });
}

const questions = (p: Page): Sent[] => p.open().filter((c) => c.method === 'tools/call' && argsOf(c).message === undefined);

/** The one question in flight. */
function question(p: Page): Sent {
  const q = questions(p);
  assert.equal(q.length, 1, 'one question is in flight');
  return q[0]!;
}

function answer(p: Page, c: Sent, result: Record<string, unknown>): void {
  p.answered.add(c.id);
  p.answer(c.id, result);
}

test('at the fast pace each question may wait, and the next goes out as soon as one is answered with news or at the end of its wait', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  const q1 = question(p);
  assert.equal(argsOf(q1).wait, HELD_QUESTION_MS);
  assert.equal(argsOf(q1).since, 1);
  // The tools hold it: nothing more is asked while it waits.
  await pass(p, 3000);
  assert.equal(questions(p).length, 1);
  // Answered with a new tree: drawn, and the next question goes out at once.
  answer(p, q1, running({ tree: tree(2, null, 'Two') }));
  await pass(p);
  assert.equal(p.screen.live!.revision, 2);
  const q2 = question(p);
  assert.equal(argsOf(q2).wait, HELD_QUESTION_MS);
  assert.equal(argsOf(q2).since, 2);
  // Answered with nothing new at the end of its wait: asked again at once.
  await pass(p, HELD_QUESTION_MS);
  answer(p, q2, running());
  await pass(p);
  assert.equal(argsOf(question(p)).wait, HELD_QUESTION_MS);
  assert.doesNotMatch(p.text(), /Try again|stopped/i);
});

test('answers that keep coming back early with nothing new: after a few, the page asks once a second and no question waits', async (t) => {
  const p = await live(t);
  for (let i = 0; i < EARLY_ANSWERS; i++) {
    await pass(p, FAST_POLL_MS);
    const q = question(p);
    assert.equal(argsOf(q).wait, HELD_QUESTION_MS, `question ${i + 1} may wait`);
    await pass(p, 200);
    answer(p, q, running());
    await pass(p);
    // An early answer with nothing new: the next question waits the usual second.
    assert.equal(questions(p).length, 0);
  }
  for (let i = 0; i < 5; i++) {
    await pass(p, FAST_POLL_MS);
    const q = question(p);
    assert.equal(argsOf(q).wait, undefined, 'the page asks without a wait for the rest of its life');
    answer(p, q, running());
    await pass(p);
  }
});

test('a held question that fails (the chat product cut it) or that the tools refuse: the page asks once a second from then on, and says nothing', async (t) => {
  for (const how of ['fails', 'refused'] as const) {
    const p = await live(t);
    await pass(p, FAST_POLL_MS);
    const q = question(p);
    assert.equal(argsOf(q).wait, HELD_QUESTION_MS);
    await pass(p, 2500);
    p.answered.add(q.id);
    if (how === 'fails') p.fail(q.id);
    else p.answer(q.id, refused('bad-message', 'That could not be done here.'));
    await pass(p);
    assert.equal(p.screen.live!.shows, 'app', how);
    assert.doesNotMatch(p.text(), /stopped answering|could not be done|Try again/i, how);
    await pass(p, FAST_POLL_MS);
    const next = question(p);
    assert.equal(argsOf(next).wait, undefined, `${how}: asked without a wait`);
    answer(p, next, running());
    await pass(p, FAST_POLL_MS);
    assert.equal(argsOf(question(p)).wait, undefined);
  }
});

test('a press refused at once beside a held question is sent again once the question was answered, and the page asks once a second after', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  const q = question(p);
  assert.equal(argsOf(q).wait, HELD_QUESTION_MS);
  const session = p.screen.live!.session!;
  const pressed = session.event('/a', 'press');
  await pass(p);
  const first = p.open().find((c) => argsOf(c).message !== undefined)!;
  assert.ok(first, 'the press went out beside the question');
  p.answered.add(first.id);
  p.fail(first.id);
  await pass(p);
  assert.equal(p.open().filter((c) => argsOf(c).message !== undefined).length, 0, 'not sent again while the question waits');
  await pass(p, 2000);
  answer(p, q, running());
  await pass(p);
  const again = p.open().find((c) => argsOf(c).message !== undefined);
  assert.ok(again, 'sent again once the question was answered');
  assert.equal(argsOf(again).message, argsOf(first).message);
  const id = JSON.parse(String(argsOf(again).message)).id as number;
  answer(p, again, running({ id, result: { ok: true }, tree: tree(2) }));
  await pass(p);
  assert.equal((await pressed).ok, true);
  assert.equal(p.screen.live!.revision, 2);
  await pass(p, FAST_POLL_MS);
  assert.equal(argsOf(question(p)).wait, undefined, 'asked without a wait from then on');
});

test('at the slow pace, nothing waits: one question every five seconds, as before', async (t) => {
  const p = await live(t);
  // Two quiet minutes, each question answered at the end of its wait with nothing new.
  const end = p.clock.now() + ACTIVE_MS;
  const askedAt = new Map<unknown, number>();
  let held = 0;
  while (p.clock.now() < end) {
    await pass(p, 100);
    for (const c of questions(p)) {
      if (!askedAt.has(c.id)) askedAt.set(c.id, p.clock.now());
      if (argsOf(c).wait !== undefined && p.clock.now() - askedAt.get(c.id)! < HELD_QUESTION_MS) continue;
      if (argsOf(c).wait !== undefined) held++;
      answer(p, c, running());
    }
  }
  assert.ok(held >= 20, `${held} questions waited while something happened lately`);
  await pass(p, SLOW_POLL_MS);
  for (const c of questions(p)) answer(p, c, running());
  await pass(p, SLOW_POLL_MS);
  const q = question(p);
  assert.equal(argsOf(q).wait, undefined, 'a question at the slow pace does not wait');
});

test('a held question answered while the document is hidden, the frame is out of view or the page is folded: nothing more is asked until it can be seen again', async (t) => {
  for (const how of ['hidden', 'out of view', 'folded'] as const) {
    const p = await live(t);
    await pass(p, FAST_POLL_MS);
    const q = question(p);
    assert.equal(argsOf(q).wait, HELD_QUESTION_MS);
    if (how === 'hidden') p.host.setHidden(true);
    if (how === 'out of view') p.host.setInView(false);
    await pass(p, 1000);
    // A newer frame shows the app: this one folds.
    answer(p, q, running(how === 'folded' ? { newest: false } : {}));
    await pass(p, 60_000);
    assert.equal(questions(p).length, 0, `${how}: nothing is asked`);
    if (how === 'folded') continue;
    if (how === 'hidden') p.host.setHidden(false);
    if (how === 'out of view') p.host.setInView(true);
    await pass(p);
    assert.equal(questions(p).length, 1, `${how}: asked at once once it can be seen`);
  }
});

test('a held question answered after a press with an older tree than the press gave: the older tree is not drawn, and the press\'s result reaches its request', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  const q = question(p);
  const session = p.screen.live!.session!;
  const pressed = session.event('/a', 'press');
  await pass(p);
  const call = p.open().find((c) => argsOf(c).message !== undefined)!;
  const id = JSON.parse(String(argsOf(call).message)).id as number;
  // The press is answered first, with revision 3; the question then with revision 2, read before the press reached the app.
  answer(p, call, running({ id, result: { ok: true }, tree: tree(3, null, 'After the press') }));
  await pass(p);
  assert.equal((await pressed).ok, true);
  answer(p, q, running({ tree: tree(2, null, 'Before the press') }));
  await pass(p);
  assert.equal(p.screen.live!.revision, 3);
  assert.equal(session.current().views[0]?.title, 'After the press');
  // The next question says the page holds revision 3.
  assert.equal(argsOf(question(p)).since, 3);
});
