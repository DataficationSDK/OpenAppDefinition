/**
 * What could not be evaluated while a draft's app ran in the chat: counted
 * from the screens the road takes, once per distinct problem, kept in a
 * file of the drafts folder for any process, and told once while it lasts;
 * a new start of the app tells it again. Only `view.expression` is counted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FLUSH_MS, MAX_TOLD_AT_ONCE, RunningProblems, problemsFile, runningProblemLine, surfaceDiagnostics, takeProblems } from '../src/app-road-problems.ts';

const POINTER = '/surfaces/visual/views/home/body/children/1';
const OVER = 'the prop "scene" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out';

/** A tree as the road takes it, with these diagnostics, and a node whose text looks like a list of diagnostics. */
function tree(revision: number, diagnostics: unknown[]): string {
  const views = [{ root: { kind: 'text', props: { value: 'not "diagnostics":[{"code":"view.expression"}] at all' } } }];
  return JSON.stringify({ v: 2, type: 'tree', tree: { revision, ended: false, views, design: {}, diagnostics, language: null, direction: 'ltr' } });
}

/** The first start of the app, and the start in place of its next version. */
const FIRST = { started: '2026-12-04T09:59:58.120Z', run: 1, version: '1.0.0' };
const NEXT = { started: FIRST.started, run: 2, version: '1.0.1' };

const over = { code: 'view.expression', message: OVER, key: 'k1', pointer: POINTER };
const design = { code: 'view.design', message: 'the design system lacks a color token a prop names' };

function folder(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-problems-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the diagnostics of a screen are read from the end of its text, whatever its nodes hold', () => {
  assert.deepEqual(surfaceDiagnostics(tree(3, [over, design])), [over, design]);
  assert.deepEqual(surfaceDiagnostics(tree(3, [])), []);
  assert.deepEqual(surfaceDiagnostics('{"v":2,"type":"tree","tree":{"revision":1'), []);
});

test('a problem is counted once a screen, told once in the next result, and told again for a new start of the app', async (t) => {
  const dir = folder(t);
  let now = Date.parse('2026-12-04T10:00:00Z');
  const counted = new RunningProblems(dir, () => now);
  for (let i = 0; i < 10; i++) {
    now += 200;
    counted.seen('flash', FIRST, tree(i, i % 2 === 1 ? [over, over, design] : [design]));
  }
  await counted.close();
  const first = await takeProblems(dir, 'flash');
  assert.equal(first.beyond, 0);
  assert.equal(first.problems.length, 1, 'one distinct problem; another code is not counted');
  const p = first.problems[0]!;
  assert.deepEqual({ count: p.count, of: p.of, pointer: p.pointer, run: p.run, started: p.started, version: p.version }, { count: 5, of: 9, pointer: POINTER, ...FIRST });
  const definition = { surfaces: { visual: { views: { home: { body: { children: [{}, { props: { label: 'Game screen' } }] } } } } } };
  const line = runningProblemLine(p, definition, '1.0.0', (s) => s);
  assert.equal(
    line,
    `While version 1.0.0 of the app ran in the chat, "Game screen" at ${POINTER} had this problem on 5 of the 9 screens the app sent the chat from 2026-12-04T10:00:00.400Z to 2026-12-04T10:00:02Z: view.expression: ${OVER}. Fix it with change_app; this problem is not told again while it lasts.`.replace('00.400Z', '00Z'),
  );
  assert.deepEqual((await takeProblems(dir, 'flash')).problems, [], 'told once');

  // The same start goes on: still told.
  counted.seen('flash', FIRST, tree(11, [over]));
  await counted.close();
  assert.deepEqual((await takeProblems(dir, 'flash')).problems, []);
  // A new start of the app, a new version say, that still fails: told again.
  counted.seen('flash', NEXT, tree(1, [over]));
  await counted.close();
  const again = await takeProblems(dir, 'flash');
  assert.equal(again.problems.length, 1);
  assert.equal(again.problems[0]!.run, 2);
  assert.equal(again.problems[0]!.version, '1.0.1');
});

/** The problems not told yet, waited for a little less than the interval of the writes that are not at once. */
async function soon(dir: string): Promise<Awaited<ReturnType<typeof takeProblems>>> {
  const until = Date.now() + FLUSH_MS - 100;
  for (;;) {
    const got = await takeProblems(dir, 'flash');
    if (got.problems.length > 0 || Date.now() >= until) return got;
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('counts are written at once for a new problem and at most once a second after', async (t) => {
  const dir = folder(t);
  const counted = new RunningProblems(dir);
  counted.seen('flash', FIRST, tree(1, [over]));
  assert.equal((await soon(dir)).problems[0]?.count, 1, 'written at once');
  counted.seen('flash', FIRST, tree(2, [{ ...over, pointer: '/surfaces/visual/views/home/body/children/2' }]));
  for (let i = 3; i < 8; i++) counted.seen('flash', FIRST, tree(i, [over]));
  const second = await soon(dir);
  assert.equal(second.problems.length, 1, 'the new problem is written at once');
  assert.equal(second.problems[0]!.pointer, '/surfaces/visual/views/home/body/children/2');
  await new Promise((r) => setTimeout(r, FLUSH_MS + 200));
  await counted.close();
});

test('at most five problems are told in one result, and the rest in the next; a file not of this shape is none', async (t) => {
  const dir = folder(t);
  const counted = new RunningProblems(dir);
  const many = Array.from({ length: 8 }, (_, i) => ({ ...over, pointer: `/surfaces/visual/views/v${i}` }));
  counted.seen('flash', FIRST, tree(1, many));
  await counted.close();
  assert.equal((await takeProblems(dir, 'flash')).problems.length, MAX_TOLD_AT_ONCE);
  assert.equal((await takeProblems(dir, 'flash')).problems.length, 8 - MAX_TOLD_AT_ONCE);
  assert.equal((await takeProblems(dir, 'flash')).problems.length, 0);
  writeFileSync(problemsFile(dir, 'other'), JSON.stringify({ format: 'oad-chat-problems', version: 2, problems: [{ code: 'view.expression', message: 'x', pointer: '', ...FIRST, count: -1, of: 1, first: 0, last: 0 }] }));
  assert.deepEqual(await takeProblems(dir, 'other'), { problems: [], beyond: 0 });
});

test('after the tools are restarted, a problem of the app is told again, though its start has the same run number', async (t) => {
  const dir = folder(t);
  const before = new RunningProblems(dir);
  before.seen('flash', FIRST, tree(1, [over]));
  await before.close();
  assert.equal((await takeProblems(dir, 'flash')).problems.length, 1);
  // The person quits the chat product and opens it the next day: a new process, whose listener numbers its starts from 1 again.
  const after = new RunningProblems(dir);
  after.seen('flash', { ...FIRST, started: '2026-12-05T08:30:00.004Z' }, tree(1, [over]));
  await after.close();
  assert.equal((await takeProblems(dir, 'flash')).problems.length, 1, 'told again after the restart');
});

test('two processes whose roads see the same start tell a problem once between them', async (t) => {
  const dir = folder(t);
  const one = new RunningProblems(dir);
  const other = new RunningProblems(dir);
  one.seen('flash', FIRST, tree(1, [over]));
  await one.close();
  assert.equal((await takeProblems(dir, 'flash')).problems.length, 1);
  other.seen('flash', FIRST, tree(1, [over]));
  await other.close();
  assert.equal((await takeProblems(dir, 'flash')).problems.length, 0);
});

test('the line names the version the problem was seen in, and asks for no fix once the draft is at another version', () => {
  const p = { ...FIRST, code: 'view.expression', pointer: POINTER, message: OVER, count: 3, of: 6, first: Date.parse('2026-12-04T10:00:00Z'), last: Date.parse('2026-12-04T10:00:02Z') };
  const labelled = { surfaces: { visual: { views: { home: { body: { children: [{}, { props: { label: 'Game screen' } }] } } } } } };
  const same = runningProblemLine(p, labelled, '1.0.0', (s) => s);
  assert.equal(
    same,
    `While version 1.0.0 of the app ran in the chat, "Game screen" at ${POINTER} had this problem on 3 of the 6 screens the app sent the chat from 2026-12-04T10:00:00Z to 2026-12-04T10:00:02Z: view.expression: ${OVER}. Fix it with change_app; this problem is not told again while it lasts.`,
  );
  // The draft was changed since, and the part is no longer where it was.
  const changed = runningProblemLine(p, { surfaces: { visual: { views: { home: { body: { children: [] } } } } } }, '1.0.1', (s) => s);
  assert.equal(
    changed,
    `While version 1.0.0 of the app ran in the chat, the part at ${POINTER} had this problem on 3 of the 6 screens the app sent the chat from 2026-12-04T10:00:00Z to 2026-12-04T10:00:02Z: view.expression: ${OVER}. The app has changed since: it is at version 1.0.1 now, which may not have this problem; it is told again if version 1.0.1 shows it too while it runs in the chat.`,
  );
  assert.doesNotMatch(changed, /Fix it/);
});
