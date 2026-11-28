import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { ManualClock } from '@openappdefinition/runtime';
import { FileStateStorage, HostError, approveInTerminal, openAppData, runApp, serveAgentStdio } from '../src/index.ts';
import type { RunningApp } from '../src/index.ts';
import { CORE, HeadlessPage, byId, logger, tempDir, writeApp } from './helpers.ts';

/**
 * Waits until `test` holds, checking it again after each turn of the event
 * loop and after `step` (which may move a manual clock). The ten seconds
 * only stop a test that would otherwise hang; nothing depends on them.
 */
async function until(test: () => boolean, what: string, step: () => void = () => {}): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    step();
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A shared value as the last save wrote it to state.json, read while the host runs. */
function written(data: string, entry: string): unknown {
  let text: string;
  try {
    text = readFileSync(join(data, 'apps', 'com.example.keeper', 'state.json'), 'utf8');
  } catch {
    return undefined;
  }
  const state = JSON.parse(text) as { entries: { key: string[]; value: unknown }[] };
  return state.entries.find((e) => e.key[2] === 'shared' && e.key[5] === entry)?.value;
}

/** Notes kept by the records provider, a reminder set with the scheduler, and a schedule that runs with nobody present. */
function keeper(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.keeper',
    version: '1.0.0',
    meta: { name: 'Keeper', description: 'Keeps notes and reminds you.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      notes: { contract: 'core:records', description: 'Your notes.', config: { collection: 'notes' } },
      clock: { contract: 'core:scheduler', description: 'Wakes the app at a time.' },
    },
    grants: {
      keepNotes: { capability: 'notes', scopes: ['records.read', 'records.write'], reason: 'Keeps your notes.' },
      wakeMe: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Reminds you, and counts the hours, also while the app is closed.' },
    },
    state: {
      notes: { type: 'integer', initial: -1, scope: 'shared', description: 'Notes counted last.' },
      woken: { type: 'integer', initial: 0, scope: 'shared', description: 'Reminders that fired.' },
      hours: { type: 'integer', initial: 0, scope: 'shared', description: 'Hours counted.' },
    },
    actions: {
      add: { description: 'Add a note.', steps: [{ call: 'notes.create', with: { fields: { text: 'a note' } } }] },
      count: { description: 'Count the notes.', steps: [{ call: 'notes.count', with: {}, as: 'n' }, { set: 'state.notes', to: '=n.count' }] },
      remind: { description: 'Remind me in an hour.', steps: [{ call: 'clock.wakeAt', with: { key: 'reminder', at: '=addDuration(env.now, "PT1H")' } }] },
    },
    rules: {
      woke: { description: 'Counts reminders.', when: { event: 'clock.wake' }, do: [{ set: 'state.woken', to: '=state.woken + 1' }] },
      hourly: { description: 'Counts hours.', when: { every: 'PT1H' }, do: [{ set: 'state.hours', to: '=state.hours + 1' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Keeper',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'line', props: { value: '=`notes ${state.notes} woken ${state.woken} hours ${state.hours}`' } },
                { control: 'core:button', id: 'add', props: { label: 'Add' }, on: { press: { run: 'add' } } },
                { control: 'core:button', id: 'count', props: { label: 'Count' }, on: { press: { run: 'count' } } },
                { control: 'core:button', id: 'remind', props: { label: 'Remind' }, on: { press: { run: 'remind' } } },
              ],
            },
          },
        },
      },
    },
  };
}

async function run(path: string, data: string, clock: ManualClock, log: (l: string) => void): Promise<RunningApp> {
  return runApp({ definition: path, data, clock, log, timeouts: { pageGraceMs: 0 } });
}

async function openPage(running: RunningApp): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(running.url);
  await page.waitFor(() => page.open('approve').length > 0 || page.status?.['state'] === 'ready', 10_000, 'the sheet or the app');
  for (const req of page.open('approve')) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await page.answer(req['id'], answer);
  }
  await page.ready();
  return page;
}

function line(p: HeadlessPage): string {
  return String(byId(p.tree(), 'line').props['value']);
}

async function press(p: HeadlessPage, id: string): Promise<void> {
  assert.deepEqual(await p.session!.event(byId(p.tree(), id).key, 'press', {}), { ok: true });
}

async function shared(data: string, entry: string): Promise<unknown> {
  const store = await openAppData(data, 'com.example.keeper');
  try {
    const ref = { app: 'com.example.keeper', instance: store.instance, scope: 'shared' as const, person: '', device: '', entry };
    return (await store.storage.load(ref))?.value;
  } finally {
    await store.close();
  }
}

test('records, wakes and the moments schedules fall due survive a restart, and what fell due meanwhile fires once', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, keeper());
  const data = join(dir, 'data');
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const { lines, log } = logger();
  const first = await run(path, data, clock, log);
  t.after(() => first.close());
  const page = await openPage(first);
  await press(page, 'add');
  await press(page, 'add');
  await press(page, 'count');
  await page.treeWhere(() => line(page).startsWith('notes 2 '));
  await press(page, 'remind');
  // The last page goes: the app holds permission to run in the background, so it keeps running.
  page.close();
  await until(() => lines.includes('the app is running with no page open: it holds permission to run in the background'), 'the app to run with no page open');
  await first.close();
  const appDir = join(data, 'apps', 'com.example.keeper');
  const wakes = JSON.parse(readFileSync(join(appDir, 'wakes.json'), 'utf8')) as { format: string; wakes: { key: string }[] };
  assert.equal(wakes.format, 'oad-wakes');
  assert.deepEqual(wakes.wakes.map((w) => w.key), ['reminder']);
  assert.match(readFileSync(join(appDir, 'records.json'), 'utf8'), /a note/);

  // Three hours later, the host starts again: the instance resumes with no session and nobody is asked anything.
  const later = new ManualClock('2026-11-13T12:00:30Z');
  const second = await run(path, data, later, log);
  assert.deepEqual(await second.ready, { ok: true });
  // What fell due is set off at once, on the host's own clock: moving it by a millisecond at a time sets it off.
  await until(() => written(data, 'woken') === 1 && written(data, 'hours') === 1, 'the reminder and the schedule to fire', () => later.advance(1));
  later.advance(1);
  await second.close();
  assert.equal(await shared(data, 'woken'), 1, 'the reminder that fell due while the host was stopped fired once');
  assert.equal(await shared(data, 'hours'), 1, 'the hourly schedule that fell due three times fired once');
  assert.ok(lines.filter((l) => l.includes('no page open')).length >= 2);

  // The notes are still there.
  const third = await run(path, data, new ManualClock('2026-11-13T12:10:00Z'), log);
  const again = await openPage(third);
  t.after(() => again.close());
  await press(again, 'count');
  await again.treeWhere(() => line(again).startsWith('notes 2 '));
  await third.close();
});

test('a wakes or records file the provider refuses fails the start, names the file and is never replaced', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, keeper());
  const data = join(dir, 'data');
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const first = await run(path, data, clock, () => {});
  const page = await openPage(first);
  await press(page, 'add');
  await press(page, 'remind');
  page.close();
  await first.close();
  const appDir = join(data, 'apps', 'com.example.keeper');
  for (const file of ['wakes.json', 'records.json']) {
    const target = join(appDir, file);
    const good = readFileSync(target, 'utf8');
    const damaged = file === 'wakes.json' ? good.replace('"reminder"', '"re\\u0000minder"').replace('"oad-wakes"', '"oad-wakes"') : good.replace('"version": 2', '"version": 99').replace('"version":2', '"version":99');
    assert.notEqual(damaged, good, `the ${file} was changed for the test`);
    writeFileSync(target, damaged);
    const err = await run(path, data, clock, () => {}).catch((e: unknown) => e);
    assert.ok(err instanceof HostError, file);
    assert.equal(err.code, 'host.data');
    assert.ok(err.message.includes(target), `the message names ${file}`);
    assert.equal(readFileSync(target, 'utf8'), damaged, `${file} was not replaced`);
    writeFileSync(target, good);
  }
  const fine = await run(path, data, clock, () => {});
  assert.deepEqual(await fine.ready, { ok: true });
  await fine.close();
});

test('a wake whose effect was not kept when the process ended fires again after a restart', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, keeper());
  const data = join(dir, 'data');
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const { lines, log } = logger();
  const first = await run(path, data, clock, log);
  t.after(() => first.close());
  const page = await openPage(first);
  await press(page, 'remind');
  page.close();
  const wakesFile = join(data, 'apps', 'com.example.keeper', 'wakes.json');
  await until(() => {
    try {
      return readFileSync(wakesFile, 'utf8').includes('"reminder"');
    } catch {
      return false;
    }
  }, 'the reminder to be kept');
  // From the moment the reminder fires, the state cannot be written: as if the process ended between two files.
  const toJSON = Object.getOwnPropertyDescriptor(FileStateStorage.prototype, 'toJSON')!;
  Object.defineProperty(FileStateStorage.prototype, 'toJSON', { ...toJSON, value: () => { throw new Error('the state could not be written'); } });
  try {
    clock.advance(3_600_001);
    await until(() => lines.some((l) => l.startsWith("the app's data could not be saved")), 'a save to fail');
    await first.close();
  } finally {
    Object.defineProperty(FileStateStorage.prototype, 'toJSON', toJSON);
  }
  assert.match(readFileSync(wakesFile, 'utf8'), /"reminder"/, 'the wakes file is not ahead of the state');
  assert.equal(await shared(data, 'woken'), undefined, 'its effect was not kept');

  const later = new ManualClock('2026-11-13T12:00:00Z');
  const second = await run(path, data, later, log);
  assert.deepEqual(await second.ready, { ok: true });
  await until(() => written(data, 'woken') === 1, 'the reminder to fire again', () => later.advance(1));
  await second.close();
  assert.equal(await shared(data, 'woken'), 1, 'the reminder fired after the restart');
});

/** The keeper whose reminder sets off a code module that counts to `state.work` before it counts the reminder. */
function slowKeeper(work: number): Record<string, unknown> {
  const def = keeper() as { grants: Record<string, unknown>; state: Record<string, unknown>; rules: Record<string, { do?: unknown }>; code?: unknown };
  def.grants['slow'] = { code: 'slow', reason: 'Works for a while.' };
  def.code = { slow: { description: 'Counts to n.', runtime: 'js', input: { n: { type: 'integer' } }, output: 'integer', source: 'export default function ({ n }) { let x = 0; for (let i = 0; i < n; i++) { x = (x + i) % 7; } return 1; }', limits: { timeMs: 30_000 } } };
  def.state['work'] = { type: 'integer', initial: work, scope: 'shared', description: 'How far the module counts.' };
  def.rules['woke']!.do = [{ code: 'slow', with: { n: '=state.work' }, as: 'r' }, { set: 'state.woken', to: '=state.woken + r' }];
  delete def.rules['hourly'];
  return def;
}

/** Runs the keeper until its reminder is kept, with no page open. */
async function reminded(t: Parameters<typeof tempDir>[0], path: string, data: string, clock: ManualClock, log: (l: string) => void, lines: string[]): Promise<RunningApp> {
  const running = await run(path, data, clock, log);
  t.after(() => running.close());
  const page = await openPage(running);
  await press(page, 'remind');
  page.close();
  await until(() => lines.includes('the app is running with no page open: it holds permission to run in the background'), 'the app to run with no page open');
  await until(() => keptWakes(data).includes('reminder'), 'the reminder to be saved');
  return running;
}

function keptWakes(data: string): string[] {
  let text: string;
  try {
    text = readFileSync(join(data, 'apps', 'com.example.keeper', 'wakes.json'), 'utf8');
  } catch {
    return [];
  }
  return (JSON.parse(text) as { wakes: { key: string }[] }).wakes.map((w) => w.key);
}

test('closing right after a wake set off work that takes a while waits for it, and keeps its effect', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, slowKeeper(3_000_000));
  const data = join(dir, 'data');
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const { lines, log } = logger();
  const first = await reminded(t, path, data, clock, log, lines);
  clock.advance(3_600_001);
  // The limit runs on the manual clock, which does not move while the host closes: only the work ending lets it return.
  await first.close();
  assert.equal(await shared(data, 'woken'), 1, 'the work of the wake finished and was kept');
  assert.deepEqual(keptWakes(data), []);
  assert.ok(!lines.some((l) => l.includes('cut short')), lines.join('\n'));
});

test('closing while work never finishes returns after the limit, says so, and keeps the wake to fire at the next start', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, slowKeeper(Number.MAX_SAFE_INTEGER));
  const data = join(dir, 'data');
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const { lines, log } = logger();
  const first = await reminded(t, path, data, clock, log, lines);
  clock.advance(3_600_001);
  let closed = false;
  const closing = first.close().then(() => {
    closed = true;
  });
  await until(() => closed, 'the host to close', () => clock.advance(500));
  await closing;
  assert.equal(lines.filter((l) => l.startsWith('work the app was doing was cut short after 5000 ms')).length, 1, lines.join('\n'));
  assert.deepEqual(keptWakes(data), ['reminder'], 'the wake whose work did not finish is kept');
  assert.equal(await shared(data, 'woken'), undefined);

  // The work is made short, and the wake fires again at the next start.
  const store = await openAppData(data, 'com.example.keeper');
  await store.storage.save({ app: 'com.example.keeper', instance: store.instance, scope: 'shared', person: '', device: '', entry: 'work' }, 1, null);
  await store.close();
  const later = new ManualClock('2026-11-13T12:00:00Z');
  const second = await run(path, data, later, log);
  t.after(() => second.close());
  assert.deepEqual(await second.ready, { ok: true });
  await until(() => written(data, 'woken') === 1, 'the reminder to fire again', () => later.advance(1));
  await second.close();
  assert.deepEqual(keptWakes(data), []);
});

/**
 * The keeper whose reminder, set an hour after a moment long past, is due at
 * once when the instance is loaded again, and sets off a module that counts
 * for a while. It offers an agent surface, so it can be served alone too.
 */
async function dueReminder(t: Parameters<typeof tempDir>[0]): Promise<{ path: string; data: string }> {
  const dir = tempDir(t);
  // About a third of a second of counting on an idle machine: still under way when the review or the agent closes at
  // once, and well within the ten seconds the host allows a module at most, also on a machine many times busier.
  const def = slowKeeper(6_000_000) as { surfaces: Record<string, unknown> };
  def.surfaces['agent'] = { instructions: 'Keeps notes.' };
  const path = writeApp(dir, def);
  const data = join(dir, 'data');
  const { lines, log } = logger();
  const first = await reminded(t, path, data, new ManualClock('2026-01-01T09:00:00Z'), log, lines);
  await first.close();
  assert.deepEqual(keptWakes(data), ['reminder']);
  assert.equal(await shared(data, 'woken'), undefined);
  return { path, data };
}

test('a review in a terminal that ends while a wake set off work waits for the work before the last save', async (t) => {
  const { path, data } = await dueReminder(t);
  // The limit is far beyond what the work takes, so only the work ending lets the review return.
  const result = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough(), timeouts: { closeMs: 600_000 } });
  assert.equal(result.ok, true);
  assert.equal(await shared(data, 'woken'), 1, 'the work of the wake finished and was kept');
  assert.deepEqual(keptWakes(data), []);
});

test('an agent served alone that is closed while a wake set off work waits for the work before the last save', async (t) => {
  const { path, data } = await dueReminder(t);
  const { lines, log } = logger();
  const served = await serveAgentStdio({ definition: path, data, stdin: new PassThrough(), stdout: new PassThrough(), log, timeouts: { closeMs: 600_000 } });
  await served.close();
  assert.equal(await shared(data, 'woken'), 1, 'the work of the wake finished and was kept');
  assert.deepEqual(keptWakes(data), []);
  assert.ok(!lines.some((l) => l.includes('cut short')), lines.join('\n'));
});

test('a review in a terminal whose work does not finish in time says so and keeps the wake', async (t) => {
  const { path, data } = await dueReminder(t);
  const output = new PassThrough();
  let printed = '';
  output.on('data', (c: Buffer) => (printed += c.toString('utf8')));
  await approveInTerminal({ definition: path, data, approveAll: true, output, timeouts: { closeMs: 0 } });
  assert.match(printed, /work the app was doing was cut short after 0 ms/);
  assert.deepEqual(keptWakes(data), ['reminder'], 'the wake whose work did not finish is kept');
});

test('a review in a terminal refused for a file it cannot read back frees the instance again, so the next one says the same', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, keeper());
  const data = join(dir, 'data');
  const first = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(first.ok, true);
  writeFileSync(join(data, 'apps', 'com.example.keeper', 'records.json'), `${JSON.stringify({ format: 'oad-records', version: 1, collections: [] })}\n`);
  for (let i = 0; i < 2; i++) {
    const e = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() }).catch((x: unknown) => x);
    assert.ok(e instanceof HostError);
    assert.equal(e.code, 'host.data');
    assert.match(e.message, /was written by an earlier version of this host/);
  }
});
