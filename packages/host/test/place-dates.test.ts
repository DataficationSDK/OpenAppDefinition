/**
 * Two sessions of one instance on different calendar dates: two devices of
 * one person whose pages say zones a day apart. A rule that stores the date
 * it counted on, in the manner an app would write it, is tested in each
 * form its trigger may take: how often it runs, whether the sessions set
 * each other off, and where the shared state ends up.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openAppData, runApp } from '../src/index.ts';
import { CORE, HeadlessPage, addressOf, byId, tempDir, writeApp } from './helpers.ts';
import { dateIn, zoneOfAnotherDate } from './place-app.ts';

/** Two zones 25 hours apart: at every moment their dates differ. */
const EAST = 'Pacific/Kiritimati';
const WEST = 'Pacific/Pago_Pago';

function counter(rule: Record<string, unknown>): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.daily',
    version: '1.0.0',
    meta: { name: 'Daily count', description: 'Counts presses, starting again each day.' },
    uses: { catalogs: { core: CORE } },
    state: {
      countedOn: { type: 'date?', scope: 'shared', description: 'The day the count is for.' },
      count: { type: 'integer', initial: 0, scope: 'shared', description: 'Presses on that day.' },
      resets: { type: 'integer', initial: 0, scope: 'shared', description: 'How often the new-day rule ran.' },
    },
    actions: { press: { description: 'Count one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
    rules: { newDay: { description: 'Starts the count again on a new day.', ...rule, do: [{ set: 'state.countedOn', to: '=env.today' }, { set: 'state.count', to: 0 }, { set: 'state.resets', to: '=state.resets + 1' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: { home: { title: 'Daily count', body: { control: 'core:stack', children: [
          { control: 'core:text', id: 'line', props: { value: '=`on ${default(state.countedOn, "none")} count ${state.count} resets ${state.resets} today ${env.today}`' } },
          { control: 'core:button', id: 'press', props: { label: 'Press' }, on: { press: { run: 'press' } } },
        ] } } },
      },
    },
  };
}

interface Outcome {
  /** How often the rule ran in the seconds measured after both pages were open, and in all. */
  inFive: number;
  resets: number;
  countedOn: string;
  /** `rule.cascade` records in the audit log. */
  cascades: number;
  /** Audit records written in the five seconds. */
  recordsInFive: number;
}

function line(page: HeadlessPage): string {
  return String(byId(page.tree(), 'line').props['value']);
}

function parse(text: string): { on: string; count: number; resets: number } {
  const m = /^on (\S+) count (\d+) resets (\d+) today/.exec(text)!;
  return { on: m[1]!, count: Number(m[2]), resets: Number(m[3]) };
}

async function auditRecords(data: string): Promise<Record<string, unknown>[]> {
  const opened = await openAppData(data, 'com.example.daily');
  try {
    return opened.audit.query({}) as unknown as Record<string, unknown>[];
  } finally {
    await opened.close();
  }
}

/**
 * `settled` is how often the rule has run once both pages are open: where the second session's opening runs it, the
 * measuring waits until the first page shows that run, so that it is not counted among the runs measured after.
 */
async function measure(t: { after(fn: () => void | Promise<void>): void }, rule: Record<string, unknown>, westZone = WEST, seconds = 5, settled?: number): Promise<Outcome> {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const running = await runApp({ definition: writeApp(dir, counter(rule)), data, people: [{ id: 'ana', name: 'Ana', devices: ['east', 'west'] }], timeouts: { pageGraceMs: 60_000 } });
  t.after(() => running.close());
  const east = await HeadlessPage.open(addressOf(running, 'ana', 'east'), `notify/en-US/${EAST}`);
  t.after(() => east.close());
  await east.ready();
  // A press, so the count has something to lose.
  assert.deepEqual(await east.session!.event(byId(east.tree(), 'press').key, 'press', {}), { ok: true });
  const west = await HeadlessPage.open(addressOf(running, 'ana', 'west'), `notify/en-US/${westZone}`);
  t.after(() => west.close());
  await west.ready();
  if (settled !== undefined) await east.treeWhere(() => parse(line(east)).resets === settled);
  await new Promise((r) => setTimeout(r, 300));
  const before = parse(line(east)).resets;
  const started = Date.now();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const after = parse(line(east));
  await running.close();
  const records = await auditRecords(data);
  const inWindow = records.filter((r) => Date.parse(String(r['at'])) >= started);
  return {
    inFive: after.resets - before,
    resets: after.resets,
    countedOn: after.on,
    cascades: records.filter((r) => (r['error'] as { code?: unknown } | undefined)?.code === 'rule.cascade' || JSON.stringify(r).includes('rule.cascade')).length,
    recordsInFive: inWindow.length,
  };
}

/** The date of this machine's own zone: the owner's session loaded as the host starts runs in it. */
const machineDate = (at: Date): string => dateIn(at, Intl.DateTimeFormat().resolvedOptions().timeZone);
const onDates = (at: Date): string[] => [dateIn(at, EAST), dateIn(at, WEST)];
const ownZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Runs a measurement whose outcome depends on which dates are equal, and runs it again when a midnight passed in one
 * of the zones while it ran: what it measured then belongs to neither day.
 */
async function steadily<T>(run: () => Promise<T>): Promise<T> {
  for (;;) {
    const at = new Date();
    const result = await run();
    const end = new Date();
    if ([ownZone(), EAST, WEST].every((z) => dateIn(at, z) === dateIn(end, z))) return result;
  }
}

// Each trigger is tested where a change happens, with the values of that place, and a change made in one session fires
// no rule in another (core section 6.4.4). So an edge-triggered rule runs at most once per edge in each session, and the
// two sessions never set each other off: nothing reaches the cascade bound.

test('as `becomes` alone, a rule that stores the date never runs: the dates differ from the start and no edge happens', { timeout: 60_000 }, async (t) => {
  const o = await measure(t, { when: { becomes: 'state.countedOn != env.today' } });
  assert.deepEqual({ resets: o.resets, countedOn: o.countedOn, cascades: o.cascades }, { resets: 0, countedOn: 'none', cascades: 0 });
});

// With `initial`, the rule runs in a session that opens while the dates differ there (core section 9). The owner's
// session opens as the host starts, in the host's own place, and stores the machine's date. The first device's page then
// joins that session, which takes the page's place without a session opening: nothing runs there, whatever its date.
// The second device opens a session of its own, so what happens next depends on its date alone, and both cases are
// tested with a zone chosen for the date it has now, not for the hour the test runs at.

test('as `becomes` with `initial`, it runs once, as the owner\'s session opens at the host\'s start in the host\'s own place, and never again where the second device opens on the machine\'s date', { timeout: 60_000 }, async (t) => {
  const o = await steadily(() => measure(t, { when: { becomes: 'state.countedOn != env.today', initial: true } }, ownZone(), 3));
  assert.equal(o.resets, 1);
  assert.equal(o.inFive, 0);
  assert.equal(o.cascades, 0);
  assert.equal(o.countedOn, machineDate(new Date()), 'the machine\'s date');
});

test('as `becomes` with `initial`, it runs once more as a second device opens a session on another date, in that session, and never after', { timeout: 60_000 }, async (t) => {
  const { zone, o } = await steadily(async () => {
    const zone = zoneOfAnotherDate();
    return { zone, o: await measure(t, { when: { becomes: 'state.countedOn != env.today', initial: true } }, zone, 3, 2) };
  });
  assert.equal(o.resets, 2, 'once as the host started, once as the second device\'s session opened');
  assert.equal(o.inFive, 0);
  assert.equal(o.cascades, 0);
  assert.equal(o.countedOn, dateIn(new Date(), zone), 'the date of the second device');
});

test('as `changes` of the date with an `if`, it never runs: nothing changes the date', { timeout: 60_000 }, async (t) => {
  const o = await measure(t, { when: { changes: 'state.countedOn' }, if: 'state.countedOn != env.today' });
  assert.deepEqual({ resets: o.resets, cascades: o.cascades }, { resets: 0, cascades: 0 });
});

test('an edge in one active session runs the rule there once; the other session, whose date the write leaves unequal, is not set off, also when it writes', { timeout: 60_000 }, async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counter({ when: { becomes: 'state.countedOn != env.today', initial: true } })), data: join(dir, 'data'), people: [{ id: 'ana', name: 'Ana', devices: ['east', 'west'] }], timeouts: { pageGraceMs: 60_000 } });
  t.after(() => running.close());
  // Both devices first in the machine's own zone, where the date is the one the rule stored as the host started: the
  // second device's session opens with the dates equal, and nothing runs there.
  const own = ownZone();
  const first = await HeadlessPage.open(addressOf(running, 'ana', 'east'), `notify/en-US/${own}`);
  await first.ready();
  const start = parse(line(first));
  assert.equal(start.resets, 1, 'once, as the owner\'s session opened at the host\'s start');
  const west = await HeadlessPage.open(addressOf(running, 'ana', 'west'), `notify/en-US/${own}`);
  t.after(() => west.close());
  await west.ready();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(parse(line(first)).resets, 1, 'no run as the second device opened on the same date');
  // A reload in a zone on another date, within the grace period: the session is active, its env.today moves, and the
  // trigger goes from not true to true there.
  first.close();
  const at = new Date();
  const zone = zoneOfAnotherDate();
  const east = await HeadlessPage.open(addressOf(running, 'ana', 'east'), `notify/en-US/${zone}`);
  t.after(() => east.close());
  await east.ready();
  await east.treeWhere(() => parse(line(east)).resets === 2);
  const moved = parse(line(east));
  assert.ok([dateIn(at, zone), dateIn(new Date(), zone)].includes(moved.on), `the date of the zone the page moved to: ${moved.on}`);
  // The west session now reads a date that is not its own, but the write was made in the east session: nothing fires there.
  await west.session!.event(byId(west.tree(), 'press').key, 'press', {});
  await new Promise((r) => setTimeout(r, 1500));
  const end = parse(line(west));
  assert.equal(end.resets, 2, 'no run in the west session, also after it wrote');
  assert.equal(end.on, moved.on);
  assert.equal(end.count, 1);
});

test('as `every` second with an `if`, the two sessions set the date back and forth once a second each, bounded by the interval; the log coalesces it', { timeout: 60_000 }, async (t) => {
  const o = await measure(t, { when: { every: 'PT1S', foreground: true }, if: 'state.countedOn != env.today' });
  assert.ok(o.inFive >= 3, `it runs on, about once a second in each session: ${o.inFive} in five seconds`);
  assert.ok(onDates(new Date()).includes(o.countedOn), `the date is whichever session ran last: ${o.countedOn}`);
  assert.equal(o.cascades, 0, 'no cascade: each run is new work started by time');
  assert.ok(o.recordsInFive <= 20, `firings under a minute apart are one audit record a minute: ${o.recordsInFive} records`);
  // In one zone the rule runs once and then its if holds no more.
  const same = await measure(t, { when: { every: 'PT1S', foreground: true }, if: 'state.countedOn != env.today' }, EAST);
  assert.ok(same.inFive <= 1, `in one zone it settles: ${same.inFive}`);
});
