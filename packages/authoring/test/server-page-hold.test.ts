/**
 * A page's question that may wait at the tools (`app_view` with `wait`),
 * with a road the test plays and a clock it holds: held while there is
 * nothing new, answered when the link changes, at the end of its wait or
 * when a newer question of the same page takes its place, and by `close`;
 * a tree no sooner than `HELD_ANSWER_GAP_MS` after the page was last given
 * one; something the host said at once; and while it waits, it holds no
 * place among the calls under way, so that what the person does goes
 * through as fast as without it. Nothing is left waiting once it was
 * answered: no timer of the clock and no listener of the road.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppRoad, LinkMark, ViewInput } from '../src/app-road.ts';
import { openDrafts } from '../src/drafts.ts';
import { PageHandles } from '../src/page-handle.ts';
import { HELD_ANSWER_GAP_MS, MAX_HELD_VIEWS, MAX_HOLD_MS, MAX_PAGE_CALLS, createPageTools } from '../src/server-page-tools.ts';
import type { HoldClock, PageCall } from '../src/server-page-tools.ts';
import { AGENT, tempRoot } from './drafts-fixtures.ts';
import { todo } from './server-page-fixtures.ts';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
};

/** A clock the test moves: its timers run only when it is moved past them. */
function heldClock(): HoldClock & { advance(ms: number): Promise<void>; timers(): number; soonest(): number } {
  let now = 1_000_000;
  let next = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++next;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => void timers.delete(id as number),
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
        await settle();
      }
      now = end;
      await settle();
    },
    timers: () => timers.size,
    /** How long until the first timer is due. */
    soonest: () => Math.min(Infinity, ...[...timers.values()].map((x) => x.at - now)),
  };
}

/** A road whose app the test changes: its tree, what its host says, and its link's end. */
function playedRoad() {
  let revision = 1;
  let changes = 0;
  let link = 1;
  let said: unknown[] = [];
  const waiting: { type: string; id: string; kind: string }[] = [];
  const waiters = new Set<() => void>();
  let placesNow = 0;
  let placesMost = 0;
  const views: ViewInput[] = [];
  const wake = (): void => {
    changes++;
    for (const w of [...waiters]) w();
  };
  const road = {
    view: async (_name: string, input: ViewInput) => {
      placesNow++;
      placesMost = Math.max(placesMost, placesNow);
      views.push(input);
      await settle();
      placesNow--;
      const host = [...waiting, ...said.splice(0)];
      return {
        ok: true,
        state: 'running',
        epoch: 'e'.repeat(32),
        version: '1.0.0',
        current: true,
        ...(revision > input.since ? { tree: { revision }, revision } : {}),
        ...(host.length > 0 ? { host } : {}),
        ...(input.message !== undefined ? { id: 1, result: { ok: true } } : {}),
        mark: { link, changes },
      };
    },
    changed: (_name: string, mark: LinkMark, signal: AbortSignal) => {
      if (signal.aborted) return Promise.resolve('aborted');
      if (mark.link !== link || mark.changes !== changes) return Promise.resolve('changed');
      return new Promise((resolve) => {
        const done = (v: string): void => {
          waiters.delete(onChange);
          signal.removeEventListener('abort', onAbort);
          resolve(v);
        };
        const onChange = (): void => done('changed');
        const onAbort = (): void => done('aborted');
        waiters.add(onChange);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  } as unknown as AppRoad;
  return {
    road,
    views,
    /** The app draws a new picture. */
    draw: () => {
      revision++;
      wake();
    },
    /** The host says something to the page. */
    say: (m: unknown) => {
      said.push(m);
      wake();
    },
    /** The host puts a request to the person. */
    ask: (id: string) => {
      waiting.push({ type: 'request', id, kind: 'permission' });
      wake();
    },
    /** The link ends: the app stopped, was replaced or paused. */
    end: () => {
      link++;
      wake();
    },
    revision: () => revision,
    waiters: () => waiters.size,
    placesNow: () => placesNow,
    placesMost: () => placesMost,
    reset: () => {
      placesMost = placesNow;
      said = [];
    },
  };
}

async function setup(t: Parameters<typeof tempRoot>[0], handlesWanted = 2) {
  const { drafts: folder } = tempRoot(t);
  const drafts = await openDrafts({ folder });
  assert.ok((await drafts.createDraft({ name: 'todo', definition: todo(), intent: 'Make it', by: AGENT })).ok);
  const handles = new PageHandles(drafts);
  const minted: string[] = [];
  for (let i = 0; i < handlesWanted; i++) minted.push((await handles.mint('todo'))!);
  const key = (await handles.pageKey())!;
  const clock = heldClock();
  const played = playedRoad();
  const tools = createPageTools({ road: played.road, handles, clock });
  return { tools, clock, played, key, handles: minted };
}

/** A call under way, and whether and with what it was answered. */
function track(p: Promise<PageCall>): { done(): boolean; call(): PageCall | undefined } {
  let got: PageCall | undefined;
  void p.then((c) => (got = c));
  return { done: () => got !== undefined, call: () => got };
}

const data = (c: PageCall | undefined): Record<string, unknown> => (c?.result.structuredContent ?? {}) as Record<string, unknown>;

/** Asks a question that may wait for each handle, one after another, each held before the next is asked. */
async function holdEach(tools: ReturnType<typeof createPageTools>, played: ReturnType<typeof playedRoad>, key: string, handles: string[]) {
  const out: ReturnType<typeof track>[] = [];
  for (const handle of handles) {
    out.push(track(tools.call('app_view', { key, handle, since: 1, wait: MAX_HOLD_MS })));
    await held(played, out.length);
  }
  return out;
}

/** Waits, in real time, until `done` holds: a call's own reading of its handle takes real time. */
async function until(what: string, done: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > end) throw new Error(`waited for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Waits, in real time, until the road holds `n` questions. */
async function held(played: ReturnType<typeof playedRoad>, n: number): Promise<void> {
  const end = Date.now() + 10_000;
  while (played.waiters() !== n) {
    if (Date.now() > end) throw new Error(`the road holds ${played.waiters()} questions, not ${n}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('a question with nothing new is held until the app draws, and is then answered with the new tree; a question about a tree the page lacks is answered at once', async (t) => {
  const { tools, clock, played, key, handles } = await setup(t);
  const [handle] = handles;
  // The page lacks revision 1: answered at once with it.
  const first = await tools.call('app_view', { key, handle, since: -1, wait: MAX_HOLD_MS });
  assert.equal((data(first)['tree'] as { revision: number }).revision, 1);
  // It holds revision 1 now: held.
  await clock.advance(HELD_ANSWER_GAP_MS);
  const q = track(tools.call('app_view', { key, handle, since: 1, wait: MAX_HOLD_MS }));
  await held(played, 1);
  await clock.advance(1000);
  assert.equal(q.done(), false, 'nothing new: still held');
  played.draw();
  await settle();
  await settle();
  assert.equal(q.done(), true, 'answered once the app drew');
  assert.equal((data(q.call())['tree'] as { revision: number }).revision, 2);
  assert.equal(q.call()!.idle, false);
  assert.equal(data(q.call())['mark'], undefined, 'where the link stood is never sent to the page');
  assert.equal(played.waiters(), 0, 'nothing waits on the road');
  assert.equal(clock.timers(), 0, 'no timer is left');
});

test('at the end of its wait a held question is answered with the app as it is now, nothing new in it', async (t) => {
  const { tools, clock, played, key, handles } = await setup(t);
  const [handle] = handles;
  const q = track(tools.call('app_view', { key, handle, since: 1, wait: 2000 }));
  await held(played, 1);
  await clock.advance(1999);
  assert.equal(q.done(), false);
  const reads = played.views.length;
  await clock.advance(1);
  await settle();
  assert.equal(q.done(), true);
  assert.equal(data(q.call())['tree'], undefined);
  assert.equal(data(q.call())['state'], 'running');
  assert.equal(q.call()!.idle, true, 'counted as a question that got nothing new');
  assert.equal(played.views.length, reads + 1, 'the app was read again as the wait ended');
  assert.equal(played.waiters(), 0);
  assert.equal(clock.timers(), 0);
});

test('a tree no sooner than the least gap after the last one the page was given, by any call; what the host says at once', async (t) => {
  const { tools, clock, played, key, handles } = await setup(t);
  const [handle] = handles;
  // A press's answer gives the page revision 1.
  const press = await tools.call('app_view', { key, handle, since: -1, message: JSON.stringify({ v: 2, type: 'back', id: 1 }) });
  assert.equal((data(press)['tree'] as { revision: number }).revision, 1);
  // Held at once after it; the app draws 30 ms later.
  const q = track(tools.call('app_view', { key, handle, since: 1, wait: MAX_HOLD_MS }));
  await held(played, 1);
  await clock.advance(30);
  played.draw();
  await until('the question to wait for the gap', () => clock.soonest() <= HELD_ANSWER_GAP_MS);
  assert.equal(q.done(), false, 'not answered within the gap');
  await clock.advance(HELD_ANSWER_GAP_MS - 31);
  assert.equal(q.done(), false);
  // The app draws again within the gap: the answer gives the newest.
  played.draw();
  await clock.advance(1);
  await settle();
  assert.equal(q.done(), true);
  assert.equal((data(q.call())['tree'] as { revision: number }).revision, 3, 'the newest tree, with what changed in between');
  // A question about a tree the page lacks, within the gap of the last one: held to the gap, then answered.
  played.draw();
  const r = track(tools.call('app_view', { key, handle, since: 1, wait: MAX_HOLD_MS }));
  await until('the question to wait for the gap', () => clock.soonest() <= HELD_ANSWER_GAP_MS);
  assert.equal(r.done(), false);
  await clock.advance(HELD_ANSWER_GAP_MS);
  await settle();
  assert.equal((data(r.call())['tree'] as { revision: number }).revision, 4);
  // Something the host said is answered at once, gap or not.
  await clock.advance(10);
  const s = track(tools.call('app_view', { key, handle, since: 4, wait: MAX_HOLD_MS }));
  await held(played, 1);
  played.say({ type: 'notification', text: 'Saved' });
  await settle();
  await settle();
  assert.equal(s.done(), true, 'what the host said is not held to the gap');
  assert.deepEqual(data(s.call())['host'], [{ type: 'notification', text: 'Saved' }]);
  // A request the page was not shown is news; once shown, a request that still waits is not.
  const a = track(tools.call('app_view', { key, handle, since: 4, wait: MAX_HOLD_MS }));
  await held(played, 1);
  played.ask('r1');
  await settle();
  await settle();
  assert.equal(a.done(), true);
  assert.equal((data(a.call())['host'] as unknown[]).length, 1);
  const b = track(tools.call('app_view', { key, handle, since: 4, wait: MAX_HOLD_MS }));
  await held(played, 1);
  assert.equal(b.done(), false, 'a request it was shown, still waiting, is not news');
  await clock.advance(MAX_HOLD_MS);
  await settle();
  assert.equal(b.done(), true);
  assert.equal(clock.timers(), 0);
  assert.equal(played.waiters(), 0);
});

test('one question held for a page: a newer one of the same page ends the older with nothing new, and one of another page waits on its own', async (t) => {
  const { tools, clock, played, key, handles } = await setup(t);
  const [a, b] = handles;
  const a1 = track(tools.call('app_view', { key, handle: a, since: 1, wait: MAX_HOLD_MS }));
  const b1 = track(tools.call('app_view', { key, handle: b, since: 1, wait: MAX_HOLD_MS }));
  await held(played, 2);
  const a2 = track(tools.call('app_view', { key, handle: a, since: 1, wait: MAX_HOLD_MS }));
  await until('the older question of the page to be ended', () => a1.done());
  assert.equal(data(a1.call())['tree'], undefined);
  assert.equal(a1.call()!.idle, true);
  assert.equal(b1.done(), false, 'the other page\'s question still waits');
  await held(played, 2);
  played.draw();
  await settle();
  await settle();
  await clock.advance(HELD_ANSWER_GAP_MS);
  assert.equal((data(a2.call())['tree'] as { revision: number }).revision, 2);
  assert.equal((data(b1.call())['tree'] as { revision: number }).revision, 2);
  assert.equal(played.waiters(), 0);
  assert.equal(clock.timers(), 0);
});

test('the link ends (the app stopped, was replaced, closed or paused): a held question is answered with the app as it is then', async (t) => {
  const { tools, played, key, handles, clock } = await setup(t);
  const [handle] = handles;
  const q = track(tools.call('app_view', { key, handle, since: 1, wait: MAX_HOLD_MS }));
  await held(played, 1);
  const reads = played.views.length;
  played.end();
  await settle();
  await settle();
  assert.equal(q.done(), true);
  assert.equal(played.views.length, reads + 1, 'the app was read again, as the page would ask');
  assert.equal(played.waiters(), 0);
  assert.equal(clock.timers(), 0);
});

test('close answers every held question with nothing new, and holds none after', async (t) => {
  const { tools, played, key, handles, clock } = await setup(t);
  const [a, b] = handles;
  const qa = track(tools.call('app_view', { key, handle: a, since: 1, wait: MAX_HOLD_MS }));
  const qb = track(tools.call('app_view', { key, handle: b, since: 1, wait: MAX_HOLD_MS }));
  await held(played, 2);
  tools.close();
  await settle();
  assert.equal(qa.done() && qb.done(), true);
  assert.equal(data(qa.call())['tree'], undefined);
  assert.equal(played.waiters(), 0);
  assert.equal(clock.timers(), 0);
  // After close, a question that may wait is answered at once.
  const later = await tools.call('app_view', { key, handle: a, since: 1, wait: MAX_HOLD_MS });
  assert.equal(data(later)['state'], 'running');
  assert.equal(played.waiters(), 0);
});

test('held questions take no place among the calls under way: with more held than the calls allowed at once, a press goes through and is answered', async (t) => {
  const n = MAX_PAGE_CALLS + 4;
  const { tools, played, key, handles, clock } = await setup(t, n + 1);
  const questions = await holdEach(tools, played, key, handles.slice(0, n));
  assert.equal(played.placesNow(), 0, 'no held question is reading the road');
  played.reset();
  const press = await tools.call('app_view', { key, handle: handles[n], since: 1, message: JSON.stringify({ v: 2, type: 'back', id: 7 }) });
  assert.equal(press.result.isError, undefined, JSON.stringify(press.result.structuredContent));
  assert.equal(data(press)['id'], 1);
  assert.equal(played.placesMost(), 1, 'the press alone read the road');
  assert.equal(questions.some((q) => q.done()), false, 'the questions still wait');
  await clock.advance(MAX_HOLD_MS);
  await settle();
  assert.ok(questions.every((q) => q.done()));
  assert.equal(played.waiters(), 0);
  assert.equal(clock.timers(), 0);
});

test(`at most ${MAX_HELD_VIEWS} questions held on a connection: one more is answered at once`, async (t) => {
  const { tools, played, key, handles, clock } = await setup(t, MAX_HELD_VIEWS + 1);
  const questions = await holdEach(tools, played, key, handles.slice(0, MAX_HELD_VIEWS));
  const more = await tools.call('app_view', { key, handle: handles[MAX_HELD_VIEWS], since: 1, wait: MAX_HOLD_MS });
  assert.equal(data(more)['state'], 'running');
  assert.equal(more.idle, true);
  await clock.advance(MAX_HOLD_MS);
  await settle();
  assert.ok(questions.every((q) => q.done()));
  assert.equal(played.waiters(), 0);
});

test('a wait is taken only within its bounds and only without a message; a wait of 0 is answered at once', async (t) => {
  const { tools, played, key, handles } = await setup(t);
  const [handle] = handles;
  for (const args of [
    { since: 1, wait: MAX_HOLD_MS + 1 },
    { since: 1, wait: -1 },
    { since: 1, wait: 1.5 },
    { since: 1, wait: '100' },
    { since: 1, wait: 100, message: JSON.stringify({ v: 2, type: 'back', id: 1 }) },
  ]) {
    const r = await tools.call('app_view', { key, handle, ...args });
    assert.equal(r.result.isError, true, JSON.stringify(args));
    assert.equal(data(r)['refused'], 'bad-message');
  }
  const zero = await tools.call('app_view', { key, handle, since: 1, wait: 0 });
  assert.equal(data(zero)['state'], 'running');
  assert.equal(played.waiters(), 0);
  // A wrong key is refused before anything, as for every call.
  const wrong = await tools.call('app_view', { key: 'x'.repeat(key.length), handle, since: 1, wait: MAX_HOLD_MS });
  assert.equal(data(wrong)['refused'], 'bad-handle');
});
