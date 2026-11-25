/**
 * A press whose act waits on a step the person takes in the browser (choosing
 * a file): the tools answer it when the step is put, with the step and no
 * result. The page then waits on nothing for it, says no refusal, and shows
 * the step's notice.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_NOT_SENT } from '../src/screen/words.ts';
import type { Sent } from './screen-frame-fakes.ts';
import { argsOf, livePage, pass, running, tree } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';

/** The page showing the app that runs, with every call it made so far answered. */
async function live(t: { after(fn: () => Promise<void>): void }): Promise<LivePage & { answered: Set<unknown>; open(): Sent[] }> {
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

const STEP = { type: 'request', id: 's1', kind: 'interaction', request: { interaction: { kind: 'pickFiles' } } };
const CHOOSE_WAITS = 'The app is waiting for you to choose a file. That cannot be done in the chat.';
const notice = (p: LivePage): string => (p.screen.chrome.notice.hidden ? '' : (p.screen.chrome.notice.textContent ?? ''));

test('a press answered as waiting on a step put to the person ends at once, with no refusal, and the step waits in its notice', async (t) => {
  const p = await live(t);
  const session = p.screen.live!.session!;
  let ended: { ok: boolean } | undefined;
  void session.event('/choose', 'press').then((r) => (ended = r));
  await pass(p);
  const press = p.open().find((c) => typeof argsOf(c).message === 'string');
  assert.ok(press, 'the press went out');
  const id = JSON.parse(String(argsOf(press).message)).id as number;
  p.answered.add(press.id);
  p.answer(press.id, running({ id, waitsOnStep: true, host: [STEP] }));
  await pass(p);
  assert.deepEqual(ended, { ok: true }, 'the press waits on nothing more here');
  assert.equal(notice(p).startsWith(CHOOSE_WAITS), true, `the notice shows the step; it shows: ${notice(p)}`);
  assert.equal(p.text().includes(LIVE_NOT_SENT), false);
  assert.equal(p.text().includes('That did not work'), false);
  assert.equal(p.callsOf('app_answer').length, 0, 'nothing is answered for the person');
});

test('an answer to a press that gives neither a result nor a step leaves the press waiting for its result', async (t) => {
  const p = await live(t);
  const session = p.screen.live!.session!;
  let ended: { ok: boolean } | undefined;
  void session.event('/choose', 'press').then((r) => (ended = r));
  await pass(p);
  const press = p.open().find((c) => typeof argsOf(c).message === 'string')!;
  const id = JSON.parse(String(argsOf(press).message)).id as number;
  p.answered.add(press.id);
  p.answer(press.id, running({ id }));
  await pass(p);
  assert.equal(ended, undefined);
});
