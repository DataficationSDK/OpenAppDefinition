/**
 * The problems of the screens sent to a person's pages, in the host's log:
 * each distinct problem once when it is first seen, then counted at most
 * once a minute of the app's clock while it lasts, nothing once it has
 * stopped, and its last count when the app stops. The clock is moved by
 * hand; no test waits for a minute.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ManualClock } from '@openappdefinition/runtime';
import { runApp } from '../src/index.ts';
import type { LogKind } from '../src/index.ts';
import { COUNT_MS, MAX_FOLLOWED, ScreenProblems } from '../src/problems.ts';
import { CORE, HeadlessPage, byId, counterDefinition, tempDir, writeApp } from './helpers.ts';

const START = '2031-05-06T07:00:00Z';

/** A log that keeps the lines of the kind `problem`, and every line apart. */
function problemLog(): { problems: string[]; all: [string, LogKind | undefined][]; log: (line: string, kind?: LogKind) => void } {
  const problems: string[] = [];
  const all: [string, LogKind | undefined][] = [];
  return {
    problems,
    all,
    log: (line, kind) => {
      all.push([line, kind]);
      if (kind === 'problem') problems.push(line);
    },
  };
}

/** A diagnostic of a prop that could not be evaluated, as a page receives it. */
function failed(pointer: string, why = ' (missing)'): Record<string, unknown> {
  return { code: 'view.expression', message: `the prop "value" could not be evaluated${why}; it is left out`, key: pointer, pointer };
}

const BOARD = {
  surfaces: { visual: { start: 'home', views: { home: { title: 'Board', body: { control: 'core:stack', children: [{ control: 'core:canvas', props: { label: 'Board', scene: '=[]' } }, { control: 'core:text', props: { value: '=1' } }] } } } } },
};
const CANVAS = '/surfaces/visual/views/home/body/children/0';
const TEXT = '/surfaces/visual/views/home/body/children/1';

test('a problem is said once, counted once a minute while it lasts, not at all once it stops, and given its last count at the stop', () => {
  const clock = new ManualClock(START);
  const { problems, log } = problemLog();
  const linked = { definition: BOARD, parts: {} } as never;
  const p = new ScreenProblems(linked, log, clock);
  const heavy = [failed(CANVAS, ', as it needed more than the budget of cost units one expression may use')];
  // Eight screens a second for a minute, every other one with the problem: the first line, then the minute's count.
  p.screen(heavy);
  for (let i = 1; i < 480; i++) {
    clock.advance(125);
    p.screen(i % 2 === 0 ? heavy : []);
  }
  assert.equal(problems.length, 1);
  clock.advance(125);
  assert.deepEqual(problems, [
    `problem: "Board" at ${CANVAS}: the prop "value" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out (view.expression); while it lasts, it is counted once a minute`,
    `problem: "Board" at ${CANVAS}: the same again on 239 of the 479 screens sent in the minute after its first line`,
  ]);
  // Another half minute of the same, then two minutes without it: one count, then nothing.
  for (let i = 0; i < 240; i++) {
    p.screen(i % 2 === 0 ? heavy : []);
    clock.advance(125);
  }
  for (let i = 0; i < 960; i++) {
    p.screen([]);
    clock.advance(125);
  }
  assert.deepEqual(problems.slice(2), [`problem: "Board" at ${CANVAS}: the same again on 120 of the 480 screens sent in the last minute`]);
  // It comes back: it is counted again, and the stop gives its last count; the first line is not said again.
  p.screen(heavy);
  p.screen([]);
  clock.advance(5_000);
  p.close();
  assert.equal(problems.length, 4);
  assert.equal(problems[3], `problem: "Board" at ${CANVAS}: the same again on 1 of the 2 screens sent since it was seen again, until the app stopped`);
  // Nothing is counted or said once stopped.
  p.screen([failed(TEXT)]);
  clock.advance(COUNT_MS * 3);
  assert.equal(problems.length, 4);
});

test('a problem seen once is said once and gets no count; a node repeated on one screen counts once; the stop gives no count of a problem that had stopped', () => {
  const clock = new ManualClock(START);
  const { problems, log } = problemLog();
  const p = new ScreenProblems({ definition: BOARD, parts: {} } as never, log, clock);
  p.screen([failed(TEXT), { ...failed(TEXT), key: 'other copy' }, { code: 'view.design', message: 'a token is missing' }]);
  for (let i = 0; i < 10; i++) {
    clock.advance(10_000);
    p.screen([]);
  }
  p.close();
  assert.deepEqual(problems, [`problem: the node at ${TEXT}: the prop "value" could not be evaluated (missing); it is left out (view.expression); while it lasts, it is counted once a minute`]);
});

test('screens with no problem, or with diagnostics of other kinds, give no line, and the counting changes nothing on the clock once stopped', () => {
  const clock = new ManualClock(START);
  const { all, log } = problemLog();
  const p = new ScreenProblems({ definition: BOARD, parts: {} } as never, log, clock);
  for (let i = 0; i < 1000; i++) {
    p.screen(i % 3 === 0 ? [{ code: 'view.limit', message: 'the views shown need more work than one update may do; the rest is left out' }] : []);
    clock.advance(250);
  }
  p.close();
  assert.deepEqual(all, []);
});

test(`more than ${MAX_FOLLOWED} distinct problems: the first ${MAX_FOLLOWED} are said each, the rest are counted together in one line`, () => {
  const clock = new ManualClock(START);
  const { problems, log } = problemLog();
  const p = new ScreenProblems({ definition: BOARD, parts: {} } as never, log, clock);
  const many = Array.from({ length: MAX_FOLLOWED + 7 }, (_, i) => failed(`/surfaces/visual/views/home/body/children/${i}`));
  for (let i = 0; i < 4; i++) p.screen(many);
  assert.equal(problems.length, MAX_FOLLOWED + 1);
  assert.equal(problems.filter((l) => l.includes('could not be evaluated')).length, MAX_FOLLOWED);
  assert.equal(problems[MAX_FOLLOWED], `problem: there are more problems than the ${MAX_FOLLOWED} followed in this start; the screens that have others are counted together once a minute while they last`);
  clock.advance(COUNT_MS);
  assert.equal(problems.length, 2 * MAX_FOLLOWED + 2);
  assert.equal(problems.at(-1), `problem: problems beyond the ${MAX_FOLLOWED} followed in this start were on 3 of the 3 screens sent in the minute after its first line`);
});

test('a problem in a part names the part, and the label is read from the part\'s own definition', () => {
  const clock = new ManualClock(START);
  const { problems, log } = problemLog();
  const linked = { definition: { surfaces: {} }, parts: { board: { definition: BOARD, parts: {} } } } as never;
  const p = new ScreenProblems(linked, log, clock);
  p.screen([{ ...failed(CANVAS), part: ['board'] }, { code: 'view.expression', message: 'the view title could not be evaluated (type)', pointer: '/surfaces/visual/views/home/title' }]);
  assert.deepEqual(problems, [
    `problem: "Board" at ${CANVAS} of the part board: the prop "value" could not be evaluated (missing); it is left out (view.expression); while it lasts, it is counted once a minute`,
    'problem: the node at /surfaces/visual/views/home/title: the view title could not be evaluated (type) (view.expression); while it lasts, it is counted once a minute',
  ]);
});

/**
 * An app whose two parts fail on every other screen: a text whose value
 * reads past the end of a list, and a labelled canvas whose scene needs more
 * than the cost budget, both when the count is odd.
 */
function flickering(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.flicker',
    version: '1.0.0',
    meta: { name: 'Flicker', description: 'Fails on every other press.' },
    uses: { catalogs: { core: CORE } },
    state: { count: { type: 'integer', initial: 0, description: 'How many presses.' } },
    actions: { bump: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Flicker',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'word', props: { value: "=state.count % 2 == 0 ? 'even' : ['a', 'b'][state.count + 2]" } },
                { control: 'core:canvas', props: { label: 'Lights', aspect: 2, scene: '=state.count % 2 == 0 ? [] : (size(range(52000)) > 0 ? [] : [])' } },
                { control: 'core:button', id: 'bump', props: { label: 'Bump' }, on: { press: { run: 'bump' } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** Screens a page has received. */
function screensOf(page: HeadlessPage): number {
  return page.arrivals.filter((a) => a.event === 'view' && a.data.startsWith('{"v":2,"type":"tree"')).length;
}

test('runApp: a prop that fails on every other screen is logged once, counted after a minute of the app\'s clock, then nothing, and given its last count when the app is stopped', async (t) => {
  const dir = tempDir(t);
  const clock = new ManualClock(START);
  const { problems, all, log } = problemLog();
  const running = await runApp({ definition: writeApp(dir, flickering()), data: join(dir, 'data'), log, clock });
  let closed = false;
  t.after(() => (closed ? undefined : running.close()));
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  await page.ready();
  // Each press is waited for until the page shows the count it gives: the text says even, or is left out.
  const press = async (n: number): Promise<void> => {
    await page.session!.event(byId(page.tree(), 'bump').key, 'press', {});
    await page.treeWhere((tree) => byId(tree, 'word').props['value'] === (n % 2 === 0 ? 'even' : undefined));
  };
  for (let n = 1; n <= 6; n++) await press(n);
  await page.waitFor(() => problems.length >= 2, 10_000, 'the first lines');
  assert.deepEqual(problems, [
    'problem: the node at /surfaces/visual/views/home/body/children/0: the prop "value" could not be evaluated (missing); it is left out (view.expression); while it lasts, it is counted once a minute',
    'problem: "Lights" at /surfaces/visual/views/home/body/children/1: the prop "scene" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out (view.expression); while it lasts, it is counted once a minute',
  ]);
  const sent = screensOf(page);
  clock.advance(COUNT_MS);
  assert.equal(problems.length, 4);
  // The screens after the first failing one: each problem was on two of them.
  const counted = /on 2 of the (\d+) screens sent in the minute after its first line$/;
  for (const line of problems.slice(2)) assert.match(line, counted);
  const of = Number(counted.exec(problems[2]!)![1]);
  assert.ok(of >= 4 && of <= sent, `${of} screens counted of ${sent} received`);
  // A minute with no screen: nothing, and the problems are no longer counted.
  clock.advance(COUNT_MS);
  assert.equal(problems.length, 4);
  // They come back, and the app stops before the minute is over: the last count of each, and no first line again.
  await press(7);
  closed = true;
  await running.close();
  assert.equal(problems.length, 6);
  for (const line of problems.slice(4)) assert.match(line, /: the same again on 1 of the 1 screen sent since it was seen again, until the app stopped$/);
  // The last counts come before the line that says the app stopped.
  const stoppedAt = all.findIndex(([line]) => line === 'stopped');
  assert.ok(stoppedAt > all.findIndex(([line]) => line === problems[5]));
});

test('runApp: an app whose expressions are all good logs no problem', async (t) => {
  const dir = tempDir(t);
  const clock = new ManualClock(START);
  const { problems, log } = problemLog();
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), log, clock });
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  await page.ready();
  for (let n = 1; n <= 4; n++) {
    await page.session!.event(byId(page.tree(), 'bump').key, 'press', {});
    await page.treeWhere((tree) => JSON.stringify(tree).includes(`Count ${n}`));
    clock.advance(COUNT_MS);
  }
  await running.close();
  assert.deepEqual(problems, []);
});
