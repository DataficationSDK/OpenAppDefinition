/**
 * An `every` rule when its person comes back. With a `background` grant
 * held, the rule fires for the instance at each of its moments while
 * nobody is present, on behalf of the owner. The owner's session then takes
 * up the instance's schedule: it does not fire again at once for a moment
 * that already fired for them. Anyone else's session, a rule marked
 * `foreground`, and every session without the grant fire once on return
 * for what fell due meanwhile.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, alice, approveAll, bob, carol, def, loadOk, makeHost, state, testRegistry } from './helpers.ts';
import { Host, SeededRandom } from '../src/index.ts';
import type { App, MemoryStorage } from '../src/index.ts';

const SECOND = 1_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ticker = () => new FakeProvider('com.example.ticker', 'org.openappdefinition.test:ticker', { ping: () => 'pong' });

/** A rule that notes, at each firing, on whose behalf it ran and when. */
function logDef(o: { background: boolean; foreground?: boolean; every: string }) {
  return def({
    capabilities: { ticker: { contract: 't:ticker', description: 'Runs.' } },
    grants: o.background ? { bg: { capability: 'ticker', scopes: ['ticker.run'], reason: 'Run in the background.' } } : {},
    state: { log: { type: 'string[]', scope: 'shared', initial: [] } },
    rules: {
      tick: {
        description: 'Tick.',
        when: { every: o.every, ...(o.foreground === true ? { foreground: true } : {}) },
        do: [{ append: 'state.log', value: '=`${user.onBehalfOf.id}@${env.now}`' }],
      },
    },
  });
}

/** The firings in a log as `person+n`, n the time since `t0` in `unit`. */
function marks(log: readonly string[], t0: number, unit: number): string[] {
  return log.map((s) => {
    const [who, at] = s.split('@');
    return `${who}+${(new Date(at!).getTime() - t0) / unit}`;
  });
}

function logOf(app: App): string[] {
  return state(app)['log'] as string[];
}

/** The moment the instance keeps for the rule, in ms. */
async function instanceMoment(storage: MemoryStorage, app: App): Promise<number> {
  const rec = await storage.load({ app: app.ref.id, instance: app.ref.instance, scope: 'shared', person: '', device: '', entry: '$schedules' });
  const at = (rec?.value as Record<string, string> | undefined)?.[JSON.stringify(['rule', [], 'tick'])];
  assert.ok(at !== undefined, 'the instance keeps a moment for the rule');
  return new Date(at).getTime();
}

type Return = 'held' | 'new' | 'restart';

interface Away {
  who: 'owner' | 'member';
  how: Return;
  background: boolean;
  foreground?: boolean;
  every: string;
  /** The interval, in ms. */
  unit: number;
  /** Whole intervals present before leaving. */
  present: number;
  /** Whole intervals away, then `extra` ms more. */
  gone: number;
  extra: number;
}

/**
 * A person present for a while, then away, then back: in the same session
 * whose surface opens again (`held`), in a new session (`new`), or in a new
 * session after the host stopped and another host resumed the instance on
 * the same storage (`restart`). Returns the firings while away, those at the
 * return with the clock not moved, and those up to the next whole interval.
 */
async function comeBack(o: Away): Promise<{ away: string[]; atReturn: string[]; next: string[] }> {
  const first = makeHost({ providers: [ticker()], ...(o.how === 'restart' ? { maxUnattended: 0 } : {}) });
  const { clock, storage } = first;
  const t0 = clock.time;
  const d = logDef(o);
  const owner = await loadOk(first.host, d, alice, 'w');
  first.host.admit(owner.ref, bob);
  first.host.admit(owner.ref, carol);
  let person = o.who === 'owner' ? owner : await loadOk(first.host, d, bob, 'w');
  if (o.who === 'member') await owner.dispose();
  const principal = o.who === 'owner' ? alice : bob;
  await person.open('visual');
  for (let i = 0; i < o.present; i++) await advance(clock, person, o.unit);
  const left = logOf(person).length;
  // Someone with the app loaded and no surface open: the instance runs as if nobody were there, and the test can wait for its work.
  let watcher: App;
  let host = first.host;
  if (o.how === 'held') {
    await person.close('visual');
    watcher = person;
  } else if (o.how === 'new') {
    watcher = await loadOk(first.host, d, carol, 'w');
    await person.dispose();
  } else {
    await person.dispose();
    host = new Host({ registry: testRegistry(), providers: [ticker()], approver: approveAll, random: new SeededRandom(9), clock, storage, grants: first.host.grants, audit: first.host.audit });
    if (o.background) assert.deepEqual(await host.resume(d, 'w'), { ok: true });
    watcher = await loadOk(host, d, carol, 'w');
  }
  for (let i = 0; i < o.gone; i++) await advance(clock, watcher, o.unit);
  await advance(clock, watcher, o.extra);
  if (o.how === 'held') await person.open('visual');
  else {
    person = await loadOk(host, d, principal, 'w');
    await person.open('visual');
  }
  const back = logOf(person).length;
  await advance(clock, person, 0);
  const atReturn = logOf(person).length;
  await advance(clock, person, o.unit - o.extra);
  const log = logOf(person);
  const result = { away: marks(log.slice(left, back), t0, o.unit), atReturn: marks(log.slice(back, atReturn), t0, o.unit), next: marks(log.slice(atReturn), t0, o.unit) };
  await person.dispose();
  if (watcher !== person) await watcher.dispose();
  return result;
}

/** What the instance fired on behalf of the owner each interval from `from` to `to`. */
function ownerEach(from: number, to: number): string[] {
  const out: string[] = [];
  for (let n = from; n <= to; n++) out.push(`alice+${n}`);
  return out;
}

const BACK: Record<Return, string> = { held: 'in the same session', new: 'in a new session', restart: 'in a new session after a restart' };

for (const how of ['held', 'new', 'restart'] as const) {
  test(`with a background grant, the owner away for thirty intervals and back ${BACK[how]} has thirty firings and none at the return, then the instance's next moment`, async () => {
    const r = await comeBack({ who: 'owner', how, background: true, every: 'PT1M', unit: MINUTE, present: 2, gone: 30, extra: 30 * SECOND });
    assert.deepEqual(r.away, ownerEach(3, 32), 'once per interval while away, on behalf of the owner');
    assert.deepEqual(r.atReturn, [], 'nothing more for a moment that already fired for the owner');
    assert.deepEqual(r.next, ['alice+33'], 'the owner\'s session fires next at the instance\'s next moment');
  });

  test(`with a background grant, a member away for thirty intervals and back ${BACK[how]} fires once on their behalf at the return`, async () => {
    const r = await comeBack({ who: 'member', how, background: true, every: 'PT1M', unit: MINUTE, present: 2, gone: 30, extra: 30 * SECOND });
    assert.deepEqual(r.away, ownerEach(3, 32), 'once per interval while away, on behalf of the owner');
    assert.deepEqual(r.atReturn, ['bob+32.5'], 'nothing ran on the member\'s behalf: once at the return');
    assert.deepEqual(r.next, []);
  });

  test(`a schedule faster than a minute, with a background grant: the owner back ${BACK[how]} joins the instance's schedule`, async () => {
    const r = await comeBack({ who: 'owner', how, background: true, every: 'PT10S', unit: 10 * SECOND, present: 2, gone: 30, extra: 5 * SECOND });
    assert.deepEqual(r.away, ownerEach(3, 32));
    assert.deepEqual(r.atReturn, []);
    assert.deepEqual(r.next, ['alice+33']);
  });
}

for (const how of ['held', 'new'] as const) {
  for (const who of ['owner', 'member'] as const) {
    const person = who === 'owner' ? 'alice' : 'bob';
    test(`a rule marked foreground fires once when the ${who} comes back ${BACK[how]}, with a background grant held`, async () => {
      const r = await comeBack({ who, how, background: true, foreground: true, every: 'PT1M', unit: MINUTE, present: 2, gone: 30, extra: 30 * SECOND });
      assert.deepEqual(r.away, []);
      assert.deepEqual(r.atReturn, [`${person}+32.5`]);
      assert.deepEqual(r.next, []);
    });

    test(`without a background grant, a schedule fires once when the ${who} comes back ${BACK[how]}`, async () => {
      const r = await comeBack({ who, how, background: false, every: 'PT1M', unit: MINUTE, present: 2, gone: 30, extra: 30 * SECOND });
      assert.deepEqual(r.away, []);
      assert.deepEqual(r.atReturn, [`${person}+32.5`]);
      assert.deepEqual(r.next, []);
    });
  }
}

test('a monthly schedule with a background grant: the owner back in a new session fires next at the instance\'s next moment, not at once', async () => {
  const { host, clock, storage } = makeHost({ providers: [ticker()] });
  const d = logDef({ background: true, every: 'P1M' });
  const owner = await loadOk(host, d, alice, 'w');
  host.admit(owner.ref, carol);
  await owner.open('visual');
  // Present for a month and an hour, then away until the fifth month and two hours more.
  await advance(clock, owner, 31 * DAY + HOUR);
  assert.equal(logOf(owner).length, 1);
  const watcher = await loadOk(host, d, carol, 'w');
  await owner.dispose();
  const until = new Date('2026-08-02T12:00:00Z').getTime();
  while (clock.time < until) await advance(clock, watcher, Math.min(DAY, until - clock.time));
  const away = logOf(watcher).slice(1);
  assert.equal(away.length, 4, 'once a month while away');
  assert.ok(away.every((s) => s.startsWith('alice@')));
  const next = await instanceMoment(storage, watcher);
  assert.ok(next > clock.time);
  const back = await loadOk(host, d, alice, 'w');
  await back.open('visual');
  await advance(clock, back, 0);
  assert.equal(logOf(back).length, 5, 'nothing at the return');
  await advance(clock, back, next - clock.time - 1);
  assert.equal(logOf(back).length, 5);
  await advance(clock, back, 1);
  assert.deepEqual(marks(logOf(back).slice(5), next, 1), ['alice+0'], 'the instance\'s next moment, on the owner\'s behalf');
  await back.dispose();
  await watcher.dispose();
});

test('the owner back before the instance\'s first moment after the last session left fires once at the return', async () => {
  const { host, clock } = makeHost({ providers: [ticker()] });
  const t0 = clock.time;
  const d = logDef({ background: true, every: 'PT1H' });
  const a = await loadOk(host, d, alice, 'w');
  await a.open('visual');
  await advance(clock, a, 30 * MINUTE);
  // The last session leaves at 30m: the instance starts its interval anew, so its first moment is 90m, and nothing fires for 60m.
  await a.close('visual');
  await advance(clock, a, 40 * MINUTE);
  assert.deepEqual(logOf(a), []);
  await a.open('visual');
  await advance(clock, a, 0);
  assert.deepEqual(marks(logOf(a), t0, MINUTE), ['alice+70'], 'once at the return');
  await a.dispose();
});

test('the owner who left before a member did, back before the instance\'s first moment, fires once at the return', async () => {
  const { host, clock } = makeHost({ providers: [ticker()] });
  const t0 = clock.time;
  const d = logDef({ background: true, every: 'PT1H' });
  const a = await loadOk(host, d, alice, 'w');
  host.admit(a.ref, bob);
  const b = await loadOk(host, d, bob, 'w');
  await a.open('visual');
  await b.open('visual');
  await advance(clock, a, 30 * MINUTE);
  await a.close('visual');
  await advance(clock, a, 30 * MINUTE);
  await advance(clock, a, 5 * MINUTE);
  // Bob's session fired at 60m on Bob's behalf; he leaves at 65m and the instance's first moment is 125m.
  await b.close('visual');
  await advance(clock, a, 35 * MINUTE);
  assert.deepEqual(marks(logOf(a), t0, MINUTE), ['bob+60']);
  await a.open('visual');
  await advance(clock, a, 0);
  assert.deepEqual(marks(logOf(a), t0, MINUTE), ['bob+60', 'alice+100'], 'nothing fired on the owner\'s behalf for 60m: once at the return');
  await a.dispose();
  await b.dispose();
});

test('a daily notification with a once key and a counter, for the owner away a week with a background grant: seven, not eight', async () => {
  const sent: string[] = [];
  const notify = new FakeProvider(
    'com.example.notify',
    'org.openappdefinition.core:notify',
    {
      send: (i, ctx) => {
        sent.push(`${ctx.person?.id}:${String(i['title'])}`);
        return 'id';
      },
    },
    '0.2.0',
  );
  const { host, clock } = makeHost({ providers: [ticker(), notify] });
  const d = def({
    capabilities: { ticker: { contract: 't:ticker', description: 'Runs.' }, notify: { contract: 'core:notify', description: 'Tells you.' } },
    grants: { bg: { capability: 'ticker', scopes: ['ticker.run'], reason: 'Run in the background.' }, tell: { capability: 'notify', scopes: ['notify.self'], reason: 'Tells you.' } },
    state: { n: { type: 'integer', scope: 'shared', initial: 0 } },
    rules: {
      daily: {
        description: 'Daily.',
        when: { every: 'P1D' },
        do: [
          { set: 'state.n', to: '=state.n + 1' },
          { call: 'notify.send', with: { title: '=`Reminder for ${env.today}`' }, once: '=`daily:${env.today}`', onError: [] },
        ],
      },
    },
  });
  // Present on 2 March from 09:00 to 10:00, away until 08:00 on 10 March.
  const a = await loadOk(host, d, alice, 'w');
  host.admit(a.ref, carol);
  await a.open('visual');
  await advance(clock, a, HOUR);
  const watcher = await loadOk(host, d, carol, 'w');
  await a.dispose();
  for (let h = 1; h < 7 * 24 + 23; h++) await advance(clock, watcher, HOUR);
  assert.equal(new Date(clock.time).toISOString(), '2026-03-10T08:00:00.000Z');
  const back = await loadOk(host, d, alice, 'w');
  await back.open('visual');
  await advance(clock, back, 0);
  assert.equal(state(back)['n'], 7);
  assert.deepEqual(sent, ['03', '04', '05', '06', '07', '08', '09'].map((day) => `alice:Reminder for 2026-03-${day}`), 'one a day, none more at the return');
  // The owner's session keeps the instance's time of day.
  await advance(clock, back, 2 * HOUR - 1);
  assert.equal(state(back)['n'], 7);
  await advance(clock, back, 1);
  assert.equal(state(back)['n'], 8);
  assert.equal(sent.at(-1), 'alice:Reminder for 2026-03-10');
  await back.dispose();
  await watcher.dispose();
});

test('a person who opens the app for the first time after it ran unattended starts one interval after they open it', async () => {
  const { host, clock } = makeHost({ providers: [ticker()] });
  const t0 = clock.time;
  const d = logDef({ background: true, every: 'PT1M' });
  const a = await loadOk(host, d, alice, 'w');
  host.admit(a.ref, bob);
  for (let i = 0; i < 5; i++) await advance(clock, a, MINUTE);
  await advance(clock, a, 30 * SECOND);
  const b = await loadOk(host, d, bob, 'w');
  await b.open('visual');
  await advance(clock, b, 0);
  assert.deepEqual(marks(logOf(b), t0, SECOND), ['alice+60', 'alice+120', 'alice+180', 'alice+240', 'alice+300']);
  await advance(clock, b, MINUTE);
  assert.deepEqual(marks(logOf(b), t0, SECOND).slice(5), ['bob+390']);
  await a.dispose();
  await b.dispose();
});
