import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { HostError, approveInTerminal, openAppData, runApp, serveAgentStdio } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import type { RawResponse } from './helpers.ts';
import { HeadlessPage, addressOf, byId, counterDefinition, countText, eventually, examplePath, logger, nodes, openAllowing, raw, shape, streamStatus, tempDir, writeApp } from './helpers.ts';

/** The counter with a value each person keeps for themselves, shown beside the shared count. */
function sharedCounter(): Record<string, unknown> {
  const def = counterDefinition();
  const state = def['state'] as Record<string, unknown>;
  state['count'] = { type: 'integer', initial: 0, scope: 'shared', description: 'How many presses, for everyone.' };
  state['mine'] = { type: 'integer', initial: 0, scope: 'user', description: 'My own presses.' };
  (def['actions'] as Record<string, unknown>)['bumpMine'] = { description: 'Add one to my own.', steps: [{ set: 'state.mine', to: '=state.mine + 1' }] };
  (def['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['required'] = true;
  (def['capabilities'] as Record<string, Record<string, unknown>>)['notify']!['required'] = true;
  const home = (def['surfaces'] as { visual: { views: { home: { body: { children: unknown[] } } } } }).visual.views.home;
  home.body.children.push({ control: 'core:text', id: 'mine', props: { value: '=`Mine ${state.mine}`' } }, { control: 'core:button', id: 'bumpMine', props: { label: 'Mine' }, on: { press: { run: 'bumpMine' } } });
  return def;
}

const ANA = { id: 'ana', name: 'Ana' };
const BEN = { id: 'ben', name: 'Ben', roles: [] as string[] };

async function start(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions>, definition: unknown = sharedCounter()): Promise<{ running: RunningApp; lines: string[]; dir: string; path: string }> {
  const dir = tempDir(t);
  const path = writeApp(dir, definition);
  const { lines, log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), log, ...options });
  t.after(() => running.close());
  return { running, lines, dir, path };
}

function mineText(page: HeadlessPage): string {
  return String(byId(page.tree(), 'mine').props['value']);
}

test('each person has an address of their own per device, and the listening lines say whose is which', async (t) => {
  const { running, lines } = await start(t, { people: [ANA, { ...BEN, devices: ['laptop', 'phone'] }], logUrl: true });
  assert.deepEqual(running.people.map((p) => [p.id, p.owner, Object.keys(p.urls)]), [['ana', true, ['browser']], ['ben', false, ['laptop', 'phone']]]);
  const all = running.people.flatMap((p) => Object.values(p.urls));
  assert.equal(new Set(all.map((u) => new URL(u).pathname)).size, 3, 'every address has a token of its own');
  assert.equal(running.url, running.people[0]!.urls['browser']);
  assert.ok(lines.includes(`listening for Ana (owner) at ${running.url}`));
  assert.ok(lines.includes(`listening for Ben on phone at ${running.people[1]!.urls['phone']}`));
});

test('a member who comes first waits calmly, cannot answer the owner\'s sheet, and opens by themselves once it is set up', async (t) => {
  const { running } = await start(t, { people: [ANA, BEN] });
  const ben = await HeadlessPage.open(addressOf(running, 'ben'));
  t.after(() => ben.close());
  const waiting = await ben.state(['waiting']);
  assert.equal(waiting['owner'], 'Ana');
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  const sheet = await ana.nextRequest('approve');
  assert.equal(ben.open().length, 0, "the member is never shown the owner's sheet");
  assert.equal(await ben.answer(sheet['id'], { tellMe: {} }), 409, "the member's token cannot answer it");
  assert.equal(await ana.answer(sheet['id'], { tellMe: {} }), 204);
  await ana.ready();
  await ben.ready();
  assert.equal(countText(ben.tree()), 'Count 0');
});

test('two people see each other\'s writes to shared state and never each other\'s own values', async (t) => {
  const { running } = await start(t, { people: [ANA, BEN] });
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  await ana.answer((await ana.nextRequest('approve'))['id'], { tellMe: {} });
  await ana.ready();
  const ben = await HeadlessPage.open(addressOf(running, 'ben'));
  t.after(() => ben.close());
  await ben.ready();
  await ana.session!.event(byId(ana.tree(), 'bump').key, 'press', {});
  await ben.treeWhere((tree) => countText(tree) === 'Count 1');
  await ana.session!.event(byId(ana.tree(), 'bumpMine').key, 'press', {});
  await ana.treeWhere(() => mineText(ana) === 'Mine 1');
  await ben.session!.event(byId(ben.tree(), 'bumpMine').key, 'press', {});
  await ben.session!.event(byId(ben.tree(), 'bumpMine').key, 'press', {});
  await ben.treeWhere(() => mineText(ben) === 'Mine 2');
  assert.equal(mineText(ana), 'Mine 1');
  // A question about Ana's own act is hers alone.
  void ana.session!.event(byId(ana.tree(), 'reset').key, 'press', {});
  await ana.treeWhere((tree) => tree.questions.length === 1);
  assert.equal(ben.tree().questions.length, 0);
  // A connection is answered only through the address it was opened at.
  assert.equal((await ben.post(`view/${ana.connection}`, JSON.stringify({ v: 2, type: 'hello' }))).status, 404);
});

test('a member reads what the runtime gives a member, and cannot turn the owner\'s permissions off', async (t) => {
  const { running } = await start(t, { people: [ANA, { ...BEN, roles: [] }, { id: 'cy', name: 'Cy' }] });
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  await ana.answer((await ana.nextRequest('approve'))['id'], { tellMe: {} });
  await ana.ready();
  const ben = await HeadlessPage.open(addressOf(running, 'ben'));
  t.after(() => ben.close());
  await ben.ready();
  const owners = (await ana.info('people')).value as { people: { id: string }[] };
  assert.deepEqual(owners.people.map((p) => p.id), ['ana', 'ben', 'cy']);
  const members = (await ben.info('people')).value as { people: { id: string }[] };
  assert.deepEqual(members.people.map((p) => p.id), ['ana', 'ben'], 'a member reads the owner and themselves');
  const perms = (await ben.info('permissions')).value as { key: string; answerable: boolean }[];
  assert.equal(perms.find((p) => p.key === 'tellMe')?.answerable, false);
  const off = (await ben.info('setPermission', { key: 'tellMe', on: false })).value as { ok: boolean };
  assert.equal(off.ok, false);
  const still = (await ana.info('permissions')).value as { key: string; status: string }[];
  assert.equal(still.find((p) => p.key === 'tellMe')?.status, 'held');
  // The activity a member reads holds the owner's acts in outline only.
  const activity = (await ben.info('activity')).value as { records: { kind: string; outline?: boolean; principal?: unknown }[] };
  const grant = activity.records.find((r) => r.kind === 'grant.issue');
  assert.ok(grant === undefined || grant.outline === true);
});

test('roles come from the caller, and a person no longer listed is dismissed when the host starts again', async (t) => {
  const finance = counterDefinition({ roles: { finance: { description: 'Approves large requests.' } } });
  const dir = tempDir(t);
  const path = writeApp(dir, finance);
  const data = join(dir, 'data');
  const { lines, log } = logger();
  const first = await runApp({ definition: path, data, log, people: [ANA, { ...BEN, roles: ['finance'] }] });
  const ana = await openAllowing(addressOf(first, 'ana'));
  assert.deepEqual(await first.ready, { ok: true });
  const people = (await ana.info('people')).value as { people: { id: string; roles: string[] }[] };
  assert.deepEqual(people.people.find((p) => p.id === 'ben')?.roles, ['finance']);
  ana.close();
  await first.close();
  const second = await runApp({ definition: path, data, log, people: [ANA] });
  assert.deepEqual(await second.ready, { ok: true });
  assert.ok(lines.some((l) => l === 'ben is no longer one of the people of this app, so their access was taken away'));
  assert.equal(second.people.length, 1);
  await second.close();
  const kept = await openAppData(data, 'com.example.hostcounter');
  try {
    const ref = { id: 'com.example.hostcounter', instance: kept.instance };
    assert.equal(kept.grants.list({ kind: 'access', app: ref, holder: 'ben', valid: true }).length, 0);
  } finally {
    await kept.close();
  }
});

test('a member who opens pages until refused keeps neither the owner nor another member out', async (t) => {
  const { running } = await start(t, { people: [ANA, BEN, { id: 'cy', name: 'Cy' }] });
  const held: HeadlessPage[] = [];
  t.after(() => held.forEach((p) => p.close()));
  for (;;) {
    const page = await HeadlessPage.open(addressOf(running, 'ben')).catch((e: Error) => e);
    if (page instanceof Error) {
      assert.equal(page.message, 'the event stream answered 503');
      break;
    }
    held.push(page);
    assert.ok(held.length <= 4, 'no more than four pages at one address');
  }
  assert.equal(held.length, 4);
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  await ana.answer((await ana.nextRequest('approve'))['id'], { tellMe: {} });
  await ana.ready();
  ana.close();
  const reloaded = await eventually(() => HeadlessPage.open(addressOf(running, 'ana')).catch(() => undefined), (p) => p !== undefined, "the owner's reload");
  t.after(() => reloaded!.close());
  await reloaded!.ready();
  const cy = await HeadlessPage.open(addressOf(running, 'cy'));
  t.after(() => cy.close());
  await cy.ready();
  assert.equal(countText(cy.tree()), 'Count 0');
});

test("one member's pages on many devices hold at most the members' share of the connections, and the owner still connects", async (t) => {
  const devices = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8'];
  const { running } = await start(t, { people: [{ ...ANA, devices: ['laptop', 'phone'] }, { ...BEN, devices }] });
  const held: HeadlessPage[] = [];
  t.after(() => held.forEach((p) => p.close()));
  const refused: number[] = [];
  for (const device of devices) {
    for (let i = 0; i < 5; i++) {
      const page = await HeadlessPage.open(addressOf(running, 'ben', device)).catch(() => undefined);
      if (page === undefined) {
        refused.push(i);
        break;
      }
      held.push(page);
    }
  }
  assert.equal(held.length, 16, 'the members hold sixteen streams together, a quarter of the 64 connections');
  assert.deepEqual(refused, [4, 4, 4, 4, 0, 0, 0, 0]);
  // The owner's addresses are held to their own bound alone.
  for (const device of ['laptop', 'phone']) {
    for (let i = 0; i < 4; i++) {
      const page = await HeadlessPage.open(addressOf(running, 'ana', device));
      held.push(page);
    }
    assert.equal(await streamStatus(addressOf(running, 'ana', device)), 503);
  }
});

test('a person on two devices has a session on each, and each page is that device\'s alone', async (t) => {
  const { running } = await start(t, { people: [{ ...ANA, devices: ['laptop', 'phone'] }] });
  const laptop = await HeadlessPage.open(addressOf(running, 'ana', 'laptop'));
  t.after(() => laptop.close());
  await laptop.answer((await laptop.nextRequest('approve'))['id'], { tellMe: {} });
  await laptop.ready();
  const phone = await HeadlessPage.open(addressOf(running, 'ana', 'phone'));
  t.after(() => phone.close());
  await phone.ready();
  await laptop.session!.event(byId(laptop.tree(), 'bumpMine').key, 'press', {});
  await phone.treeWhere(() => mineText(phone) === 'Mine 1');
  // A question about the act on the laptop stays on the laptop.
  void laptop.session!.event(byId(laptop.tree(), 'reset').key, 'press', {});
  await laptop.treeWhere((tree) => tree.questions.length === 1);
  assert.equal(phone.tree().questions.length, 0);
});

test('the purchase approval example in three windows: a requester, a manager and someone from finance', async (t) => {
  const dir = tempDir(t);
  const { lines, log } = logger();
  const running = await runApp({
    definition: examplePath('purchase-approval'),
    data: join(dir, 'data'),
    log,
    people: [
      { id: 'maria', name: 'Maria' },
      { id: 'dev', name: 'Dev' },
      { id: 'fin', name: 'Fin', roles: ['finance'] },
    ],
  });
  t.after(() => running.close());
  const pages: HeadlessPage[] = [];
  for (const p of running.people) {
    const page = await HeadlessPage.open(Object.values(p.urls)[0]!);
    t.after(() => page.close());
    pages.push(page);
  }
  const owner = pages[0]!;
  await owner.waitFor(() => owner.open('approve').length > 0 || owner.status?.['state'] === 'ready', 20_000, 'the sheet or the app');
  for (const req of owner.open('approve')) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await owner.answer(req['id'], answer);
  }
  for (const page of pages) {
    await page.ready();
    assert.ok(nodes(page.tree()).length > 0);
    assert.ok((page.tree().sections ?? []).length > 0, 'the app has sections');
  }
  assert.ok(lines.filter((l) => l.startsWith('listening for ')).length === 3);
});

/** The counter with two roles, finance and audit. */
function withRoles(): Record<string, unknown> {
  return counterDefinition({ roles: { finance: { description: 'Approves large requests.' }, audit: { description: 'Reads the books.' } } });
}

/** Runs once and waits until the instance is set up, then closes. */
async function setUp(options: RunOptions): Promise<void> {
  const running = await runApp(options);
  try {
    // Shared among several people, the app puts its optional instance requests to the owner as it is set up.
    if ((options.people?.length ?? 1) > 1) (await openAllowing(running.url)).close();
    assert.deepEqual(await running.ready, { ok: true });
  } finally {
    await running.close();
  }
}

async function refused(options: RunOptions): Promise<HostError> {
  try {
    const running = await runApp(options);
    await running.close();
  } catch (e) {
    assert.ok(e instanceof HostError);
    return e;
  }
  assert.fail('the host started');
}

test('whoever set the app up stays its owner: another person listed first is refused before anything listens or is written', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, withRoles());
  const data = join(dir, 'data');
  const { lines, log } = logger();
  await setUp({ definition: path, data, log, people: [ANA, BEN] });
  const grants = join(data, 'apps', 'com.example.hostcounter', 'grants.json');
  const before = readFileSync(grants, 'utf8');
  lines.length = 0;
  const e = await refused({ definition: path, data, log, people: [BEN, ANA] });
  assert.equal(e.code, 'host.options');
  assert.equal(e.message, 'This app was set up in this data directory by ana, who stays its owner: whoever set an app up here owns it for as long as its data is kept. Name ana first among the people, or use another data directory.');
  assert.ok(!lines.some((l) => l.startsWith('listening')), 'nothing listened');
  assert.equal(readFileSync(grants, 'utf8'), before, 'nothing was written');
  // Listed as before, nobody is dismissed and Ben opens.
  const again = await runApp({ definition: path, data, log, people: [ANA, BEN] });
  t.after(() => again.close());
  assert.deepEqual(await again.ready, { ok: true });
  assert.ok(!lines.some((l) => l.includes('no longer one of the people')));
  const ben = await HeadlessPage.open(addressOf(again, 'ben'));
  t.after(() => ben.close());
  await ben.ready();
});

test("the owner's roles are set when the app is set up: left out later they stay as they are, and different ones are refused", async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, withRoles());
  const data = join(dir, 'data');
  const { lines, log } = logger();
  await setUp({ definition: path, data, log, people: [{ ...ANA, roles: ['audit'] }, BEN] });
  const e = await refused({ definition: path, data, log, people: [{ ...ANA, roles: ['audit', 'finance'] }, BEN] });
  assert.equal(e.code, 'host.options');
  assert.equal(e.message, "The owner, Ana, holds the roles audit. An owner's roles were set when the app was first set up here and do not change. Leave the owner's roles out, or give exactly those.");
  // Given wrongly together with a member's role, the owner's roles are still the ones set at install, not ones to give now.
  const fin = { id: 'fin', name: 'Fin', roles: ['finance'] };
  const e3 = await refused({ definition: path, data, log, people: [{ ...ANA, roles: [] }, BEN, fin] });
  assert.equal(e3.message, "The owner, Ana, holds the roles audit. An owner's roles were set when the app was first set up here and do not change. Leave the owner's roles out, or give exactly those.");
  await setUp({ definition: path, data, log, people: [{ ...ANA, roles: ['audit'] }, BEN] });
  const lines0 = lines.length;
  const later = await runApp({ definition: path, data, log, people: [ANA, BEN] });
  t.after(() => later.close());
  assert.deepEqual(await later.ready, { ok: true });
  assert.ok(!lines.slice(lines0).some((l) => l.includes('role')), 'nothing is said of roles left out');
  const ana = await HeadlessPage.open(later.url);
  t.after(() => ana.close());
  await ana.ready();
  const people = (await ana.info('people')).value as { people: { id: string; roles: string[] }[] };
  assert.deepEqual(people.people.find((p) => p.id === 'ana')?.roles, ['audit']);
  // An owner who holds every role: giving them all by name is the same.
  const dir2 = tempDir(t);
  const path2 = writeApp(dir2, withRoles());
  await setUp({ definition: path2, data: join(dir2, 'data'), people: [ANA] });
  await setUp({ definition: path2, data: join(dir2, 'data'), people: [{ ...ANA, roles: ['finance', 'audit'] }] });
  const e2 = await refused({ definition: path2, data: join(dir2, 'data'), people: [{ ...ANA, roles: [] }] });
  assert.match(e2.message, /^The owner, Ana, holds every role the app declares\. An owner's roles were set when the app was first set up here/);
});

test('an agent served alone and a review in a terminal refuse a different owner or different owner\'s roles in the same words, and change nothing', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, withRoles());
  const data = join(dir, 'data');
  await setUp({ definition: path, data, people: [{ ...ANA, roles: ['audit'] }, BEN] });
  const appDir = join(data, 'apps', 'com.example.hostcounter');
  const files = ['grants.json', 'audit.json', 'index.json', 'state.json'];
  const before = files.map((f) => readFileSync(join(appDir, f), 'utf8'));
  const cases: [Pick<RunOptions, 'people' | 'person'>, string][] = [
    [{ people: [BEN, ANA] }, 'This app was set up in this data directory by ana, who stays its owner: whoever set an app up here owns it for as long as its data is kept. Name ana first among the people, or use another data directory.'],
    [{ person: { id: 'ben', name: 'Ben' } }, 'This app was set up in this data directory by ana, who stays its owner: whoever set an app up here owns it for as long as its data is kept. Name ana first among the people, or use another data directory.'],
    [{ people: [{ ...ANA, roles: ['finance'] }] }, "The owner, Ana, holds the roles audit. An owner's roles were set when the app was first set up here and do not change. Leave the owner's roles out, or give exactly those."],
  ];
  for (const [given, words] of cases) {
    const viaRun = await refused({ definition: path, data, ...given });
    assert.equal(viaRun.message, words);
    const output = new PassThrough();
    let printed = '';
    output.on('data', (c: Buffer) => (printed += c.toString('utf8')));
    for (const attempt of [
      () => serveAgentStdio({ definition: path, data, ...given, approveAll: true, stdin: new PassThrough(), stdout: new PassThrough() }),
      () => approveInTerminal({ definition: path, data, ...given, approveAll: true, output }),
    ]) {
      const e = await attempt().catch((x: unknown) => x);
      assert.ok(e instanceof HostError, String(e));
      assert.equal(e.code, 'host.options');
      assert.equal(e.message, words);
    }
    assert.equal(printed, '', 'nothing was reviewed');
  }
  assert.deepEqual(files.map((f) => readFileSync(join(appDir, f), 'utf8')), before, 'nothing was written');
  assert.ok(!existsSync(join(appDir, 'lock')), 'the instance is free again');
});

test("a first run of an agent served alone or of a review in a terminal sets the owner's roles as runApp does, refuses an undeclared role, and later runs keep them", async (t) => {
  const firstRuns: [string, (options: Pick<RunOptions, 'definition' | 'data' | 'people'>) => Promise<unknown>][] = [
    ['a review in a terminal', (o) => approveInTerminal({ ...o, approveAll: true, output: new PassThrough() })],
    [
      'an agent served alone',
      async (o) => {
        const served = await serveAgentStdio({ ...o, approveAll: true, stdin: new PassThrough(), stdout: new PassThrough() });
        await served.close();
      },
    ],
  ];
  for (const [what, first] of firstRuns) {
    const dir = tempDir(t);
    const path = writeApp(dir, withRoles());
    const data = join(dir, 'data');
    // An undeclared role is refused before anything is written.
    const undeclared = await first({ definition: path, data, people: [{ ...ANA, roles: ['root'] }] }).catch((e: unknown) => e);
    assert.ok(undeclared instanceof HostError && undeclared.code === 'host.options', `${what}: ${String(undeclared)}`);
    assert.equal(undeclared.message, 'The role root, given to the owner, Ana, is not one this app declares. It declares: audit, finance.');
    assert.ok(!existsSync(join(data, 'apps')), `${what}: nothing was written`);
    // The roles given are the owner's from the first set up on.
    await first({ definition: path, data, people: [{ ...ANA, roles: ['finance'] }] });
    const running = await runApp({ definition: path, data, people: [{ ...ANA, roles: ['finance'] }] });
    try {
      assert.deepEqual(await running.ready, { ok: true }, what);
      const ana = await HeadlessPage.open(running.url);
      await ana.ready();
      const people = (await ana.info('people')).value as { people: { id: string; roles: string[] }[] };
      assert.deepEqual(people.people.find((p) => p.id === 'ana')?.roles, ['finance'], what);
      ana.close();
    } finally {
      await running.close();
    }
    // A later run with other roles is refused in runApp's words, and nothing is changed.
    const appDir = join(data, 'apps', 'com.example.hostcounter');
    const before = ['grants.json', 'audit.json', 'index.json'].map((f) => readFileSync(join(appDir, f), 'utf8'));
    const words = "The owner, Ana, holds the roles finance. An owner's roles were set when the app was first set up here and do not change. Leave the owner's roles out, or give exactly those.";
    const again = await first({ definition: path, data, people: [{ ...ANA, roles: ['audit'] }] }).catch((e: unknown) => e);
    assert.ok(again instanceof HostError, what);
    assert.equal(again.message, words);
    assert.equal((await refused({ definition: path, data, people: [{ ...ANA, roles: ['audit'] }] })).message, words);
    assert.deepEqual(['grants.json', 'audit.json', 'index.json'].map((f) => readFileSync(join(appDir, f), 'utf8')), before, `${what}: nothing was changed`);
  }
  // Left out on a first run, the owner holds every role the app declares.
  const dir = tempDir(t);
  const path = writeApp(dir, withRoles());
  await approveInTerminal({ definition: path, data: join(dir, 'data'), people: [ANA], approveAll: true, output: new PassThrough() });
  assert.match((await refused({ definition: path, data: join(dir, 'data'), people: [{ ...ANA, roles: ['finance'] }] })).message, /^The owner, Ana, holds every role the app declares\./);
});

test('the messages about the owner\'s roles read correctly for an owner called You', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, withRoles());
  const data = join(dir, 'data');
  // The short form names the owner You.
  const undeclared = await refused({ definition: path, data, roles: ['root'] });
  assert.equal(undeclared.message, 'The role root, given to the owner, You, is not one this app declares. It declares: audit, finance.');
  await setUp({ definition: path, data });
  const differ = await refused({ definition: path, data, roles: ['finance'] });
  assert.equal(differ.message, "The owner, You, holds every role the app declares. An owner's roles were set when the app was first set up here and do not change. Leave the owner's roles out, or give exactly those.");
  const running = await runApp({ definition: path, data, people: [{ id: 'local-user', name: 'You' }, BEN] });
  t.after(() => running.close());
  assert.throws(() => running.dismiss('local-user'), (e: unknown) => e instanceof HostError && e.message === 'The owner, You, set the app up and owns it, so their access cannot be taken away.');
  for (const message of [undeclared.message, differ.message]) assert.ok(!/\bYou (holds|has|owns)\b|(^|\. )You is\b/.test(message), message);
});

test("a member's roles are among the owner's and declared by the app, or the host refuses before anything listens, is written or is asked", async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, withRoles());
  const data = join(dir, 'data');
  const { lines, log } = logger();
  const fin = { id: 'fin', name: 'Fin', roles: ['finance'] };
  let e = await refused({ definition: path, data, log, people: [{ ...ANA, roles: [] }, BEN, fin] });
  assert.equal(e.code, 'host.options');
  assert.equal(e.message, "Fin is given the role finance, which the owner, Ana, does not hold: a member's roles come from the owner's. Leave the owner's roles out so that the owner holds every role, or give the owner finance too.");
  assert.ok(!existsSync(data), 'nothing was written');
  assert.equal(lines.length, 0, 'nothing listened and nobody was asked');
  e = await refused({ definition: path, data, log, people: [ANA, { ...fin, roles: ['boss'] }] });
  assert.equal(e.message, 'Fin is given the role boss, which this app does not declare. It declares: audit, finance.');
  // Once set up, the check is against what the owner really holds.
  await setUp({ definition: path, data, log, people: [{ ...ANA, roles: ['audit'] }, BEN] });
  e = await refused({ definition: path, data, log, people: [ANA, BEN, fin] });
  assert.equal(e.message, "Fin is given the role finance, which the owner, Ana, does not hold: a member's roles come from the owner's, and the owner's were set when the app was first set up here. Give Fin only roles among: audit.");
  const running = await runApp({ definition: path, data, log, people: [ANA, BEN, { ...fin, roles: ['audit'] }] });
  t.after(() => running.close());
  assert.deepEqual(await running.ready, { ok: true });
  assert.ok(!lines.some((l) => l.includes('could not be given access')));
  const page = await HeadlessPage.open(addressOf(running, 'fin'));
  t.after(() => page.close());
  await page.ready();
});

test('a member dismissed while a page is open: the page is told once, its stream ends, its address answers nothing, and the others are untouched', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, sharedCounter());
  const data = join(dir, 'data');
  const { lines, log } = logger();
  const cy = { id: 'cy', name: 'Cy' };
  const running = await runApp({ definition: path, data, log, people: [ANA, BEN, cy], limits: { streams: 1 }, timeouts: { pageGraceMs: 60_000 } });
  t.after(() => running.close());
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  await ana.answer((await ana.nextRequest('approve'))['id'], { tellMe: {}, spinning: false });
  await ana.ready();
  const ben = await HeadlessPage.open(addressOf(running, 'ben'));
  t.after(() => ben.close());
  await ben.ready();
  assert.equal(await streamStatus(addressOf(running, 'cy')), 503, "Ben's page holds the members' one place");
  assert.throws(() => running.dismiss('ana'), (e: unknown) => e instanceof HostError && e.code === 'host.options' && e.message === 'The owner, Ana, set the app up and owns it, so their access cannot be taken away.');
  assert.throws(() => running.dismiss('zed'), (e: unknown) => e instanceof HostError && e.code === 'host.options');
  running.dismiss('ben');
  await ben.waitFor(() => ben.ended, 10_000, "the end of Ben's stream");
  const ended = ben.host.filter((m) => m.type === 'status' && m['state'] === 'ended');
  assert.deepEqual(ended, [{ type: 'status', state: 'ended', reason: 'dismissed' }], 'told once, with the reason');
  assert.equal((ben.tree() as { ended?: unknown }).ended, true, "the presenter's last tree carries the end");
  assert.ok(lines.includes("Ben's access was taken away while the app runs"));
  const port = Number(new URL(running.url).port);
  const benPath = new URL(addressOf(running, 'ben')).pathname;
  const unknown = `/${'x'.repeat(43)}/`;
  const json = { 'content-type': 'application/json' };
  for (const [method, rest, body] of [['GET', ''], ['GET', 'app.js'], ['GET', 'app.css'], ['GET', 'manifest.webmanifest'], ['GET', 'icon.svg'], ['GET', 'events'], ['GET', 'files/x'], ['POST', 'answer', '{}'], ['POST', 'info', '{"part":"people"}'], ['POST', 'reopen', '{}'], ['POST', 'upload', '{}'], ['POST', `view/${ben.connection}`, '{}']] as [string, string, string?][]) {
    const options = body === undefined ? {} : { headers: json, body };
    const got = await raw(port, { method, path: `${benPath}${rest}`, ...options });
    const want = await raw(port, { method, path: `${unknown}${rest}`, ...options });
    assert.deepEqual(shape(got), shape(want), `${method} ${rest || '/'} at the ended address`);
  }
  // The others are untouched, and the place Ben's page held is free.
  await ana.session!.event(byId(ana.tree(), 'bump').key, 'press', {});
  await ana.treeWhere((tree) => countText(tree) === 'Count 1');
  const cyPage = await HeadlessPage.open(addressOf(running, 'cy'));
  t.after(() => cyPage.close());
  await cyPage.ready();
  assert.equal(countText(cyPage.tree()), 'Count 1');
  ana.close();
  cyPage.close();
  ben.close();
  await running.close();
  // Still listed at the next start, Ben is admitted again then.
  const next = await runApp({ definition: path, data, log, people: [ANA, BEN, cy] });
  t.after(() => next.close());
  assert.deepEqual(await next.ready, { ok: true });
  assert.ok(lines.includes('Ben was given access'));
  const again = await HeadlessPage.open(addressOf(next, 'ben'));
  t.after(() => again.close());
  await again.ready();
});

test("a dismissed member's other device is told nothing about access: its stream is refused as at an unknown address", async (t) => {
  const { running } = await start(t, { people: [ANA, { ...BEN, devices: ['laptop', 'phone'] }] }, counterDefinition());
  const ana = await openAllowing(running.url);
  t.after(() => ana.close());
  assert.deepEqual(await running.ready, { ok: true });
  running.dismiss('ben');
  assert.equal(await streamStatus(addressOf(running, 'ben', 'phone')), 404);
  assert.equal(await streamStatus(`${new URL(running.url).origin}/${'x'.repeat(43)}/`), 404);
});

/** Every path and method at an address, compared with the same request at an address nobody has. */
async function answersAsUnknown(port: number, address: string, connection = 'x'): Promise<void> {
  const path = new URL(address).pathname;
  const unknown = `/${'x'.repeat(43)}/`;
  const json = { 'content-type': 'application/json' };
  for (const [method, rest, body] of [['GET', ''], ['GET', 'app.js'], ['GET', 'app.css'], ['GET', 'manifest.webmanifest'], ['GET', 'icon.svg'], ['GET', 'events'], ['GET', 'files/x'], ['POST', 'answer', '{}'], ['POST', 'info', '{"part":"people"}'], ['POST', 'reopen', '{}'], ['POST', 'upload', '{}'], ['POST', `view/${connection}`, '{}'], ['PUT', '']] as [string, string, string?][]) {
    const options = body === undefined ? {} : { headers: json, body };
    const got = await raw(port, { method, path: `${path}${rest}`, ...options });
    const want = await raw(port, { method, path: `${unknown}${rest}`, ...options });
    assert.deepEqual(shape(got), shape(want), `${method} ${rest || '/'} at ${address.slice(-12)}`);
  }
}

test('a member dismissed on two devices with a page open on one: every address of theirs answers as an unknown one, and what they had goes', async (t) => {
  const { running, lines } = await start(t, { people: [ANA, { ...BEN, devices: ['laptop', 'phone'] }], agent: { for: 'ben' }, timeouts: { pageGraceMs: 60_000 } }, counterDefinition());
  const ana = await openAllowing(running.url);
  t.after(() => ana.close());
  const port = ana.port;
  // The phone's page has gone, and its session waits out the grace period.
  const phone = await HeadlessPage.open(addressOf(running, 'ben', 'phone'));
  await phone.ready();
  phone.close();
  const laptop = await HeadlessPage.open(addressOf(running, 'ben', 'laptop'));
  t.after(() => laptop.close());
  await laptop.ready();
  // Ben has an upload waiting, which Ana's address can fetch while it is there.
  const up = await laptop.post('upload', JSON.stringify({ name: 'a.txt', mediaType: 'text/plain', data: Buffer.from('hello').toString('base64') }));
  assert.equal(up.status, 200);
  const uri = (JSON.parse(up.body) as { uri: string }).uri;
  const fileAt = (): Promise<number> => raw(port, { path: `${new URL(running.url).pathname}files/${encodeURIComponent(uri)}` }).then((r) => r.status);
  assert.equal(await fileAt(), 200);
  // Ben's agent is connected.
  const mcp = (): Promise<RawResponse> => raw(port, { method: 'POST', path: '/mcp', headers: { authorization: `Bearer ${running.agent!.token}`, 'content-type': 'application/json' }, body: '{}' });
  assert.equal((await mcp()).status, 400, 'the endpoint answers before');

  running.dismiss('ben');
  await laptop.waitFor(() => laptop.ended, 10_000, "the end of Ben's stream on the laptop");
  assert.deepEqual(laptop.host.filter((m) => m.type === 'status' && m['state'] === 'ended'), [{ type: 'status', state: 'ended', reason: 'dismissed' }]);
  await answersAsUnknown(port, addressOf(running, 'ben', 'laptop'), laptop.connection);
  await answersAsUnknown(port, addressOf(running, 'ben', 'phone'));
  assert.equal(await streamStatus(addressOf(running, 'ben', 'phone')), 404);
  // The upload that waited is gone, and the agent is served no more: its endpoint answers as a path that names nothing.
  assert.equal(await fileAt(), 404);
  assert.deepEqual(shape(await mcp()), shape(await raw(port, { method: 'POST', path: '/nothing', headers: { 'content-type': 'application/json' }, body: '{}' })));
  assert.ok(lines.some((l) => l === 'the address of Ben on phone was ended (dismissed)' || l === 'the session of Ben on phone ended (dismissed)'));
  // The owner is untouched.
  await ana.session!.event(byId(ana.tree(), 'bump').key, 'press', {});
  await ana.treeWhere((tree) => countText(tree) === 'Count 1');
});

test('a member dismissed with no page open anywhere: every address of theirs answers as an unknown one', async (t) => {
  const { running } = await start(t, { people: [ANA, { ...BEN, devices: ['laptop', 'phone'] }] }, counterDefinition());
  const ana = await openAllowing(running.url);
  t.after(() => ana.close());
  running.dismiss('ben');
  await answersAsUnknown(ana.port, addressOf(running, 'ben', 'laptop'));
  await answersAsUnknown(ana.port, addressOf(running, 'ben', 'phone'));
  assert.equal(await streamStatus(addressOf(running, 'ben', 'laptop')), 404);
  // Dismissed before anything was open, Ben's access is not given back while the host runs.
  assert.equal((await ana.info('people')).status, 200);
});

test("the owner's other devices follow: once the app is turned on on one, a device showing the decline opens, and so does a reload of one", async (t) => {
  const { running } = await start(t, { people: [{ ...ANA, devices: ['laptop', 'phone', 'tablet'] }, BEN] });
  const laptop = await HeadlessPage.open(addressOf(running, 'ana', 'laptop'));
  t.after(() => laptop.close());
  await laptop.answer((await laptop.nextRequest('approve'))['id'], { tellMe: false, spinning: false });
  await laptop.state(['declined']);
  const phone = await HeadlessPage.open(addressOf(running, 'ana', 'phone'));
  t.after(() => phone.close());
  await phone.state(['declined']);
  const tablet = await HeadlessPage.open(addressOf(running, 'ana', 'tablet'));
  await tablet.state(['declined']);
  tablet.close();
  const opened = await laptop.post('reopen', JSON.stringify({ allow: ['tellMe'] }));
  assert.equal(opened.status, 200);
  await laptop.ready();
  await phone.ready();
  // The tablet had no page open then; its reload tries again and opens.
  const reloaded = await HeadlessPage.open(addressOf(running, 'ana', 'tablet'));
  t.after(() => reloaded.close());
  await reloaded.ready();
  assert.equal(countText(reloaded.tree()), 'Count 0');
});

/** The shared counter with an optional request the host asks for: notifying the others. */
function withOptional(): Record<string, unknown> {
  const def = sharedCounter();
  (def['grants'] as Record<string, unknown>)['tellOthers'] = { capability: 'notify', scopes: ['notify.others'], reason: 'Tells the others when the count is reset.', required: false };
  return def;
}

test("shared among several people, the instance's optional requests are put to the owner as the app is set up; with one person they wait for a use", async (t) => {
  const { running } = await start(t, { people: [ANA, BEN] }, withOptional());
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  const sheet = await ana.nextRequest('approve');
  assert.equal(sheet['moment'], 'load');
  const requests = sheet['requests'] as { key: string; required: boolean }[];
  // The optional code module is not on it: nobody is asked for code.
  assert.deepEqual(requests.map((r) => [r.key, r.required]), [['tellMe', true], ['tellOthers', false]], 'one sheet, the optional one with the required');
  await ana.answer(sheet['id'], { tellMe: {}, tellOthers: {} });
  await ana.ready();
  const ben = await HeadlessPage.open(addressOf(running, 'ben'));
  t.after(() => ben.close());
  await ben.ready();
  assert.equal(ben.open('approve').length, 0, 'the member is asked nothing');
  // The member's use of the instance's code runs (the module never returns, so it ends at its time limit, not refused).
  await ben.session!.event(byId(ben.tree(), 'spin').key, 'press', {});
  await ben.treeWhere((tree) => String(byId(tree, 'note').props['value']) === 'code.limit', 20_000);
  // With one person, the optional request is not on the sheet.
  const { running: alone } = await start(t, { people: [ANA] }, withOptional());
  const solo = await HeadlessPage.open(alone.url);
  t.after(() => solo.close());
  const one = await solo.nextRequest('approve');
  assert.deepEqual((one['requests'] as { key: string }[]).map((r) => r.key), ['tellMe']);
});
