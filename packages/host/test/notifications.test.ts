/**
 * Notifications on the desktop host, with programs standing in for pages:
 * a notification is kept for the person it is for, in the data directory,
 * and shown only on that person's pages that say they show notifications;
 * it waits while none is open, survives a restart, is seen and cleared per
 * person, is bounded, carries the agent that started it, and never holds
 * the call that sent it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Notification } from '@openappdefinition/providers';
import { NOTIFICATION_BOUNDS, NotificationStore, abilitiesSaid, readAbilities, runApp } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { HeadlessPage, addressOf, byId, logger, nodes, tempDir, writeApp } from './helpers.ts';
import type { HostMessage } from './helpers.ts';
import { BODY, TITLE, noticeApp } from './notice-app.ts';

const ANA = { id: 'ana', name: 'Ana' };
const BEA = { id: 'bea', name: 'Bea', roles: [] as string[] };

interface Shown {
  id: string;
  at: string;
  title: string;
  body?: string;
  opens: boolean;
  agent: { id: string; name?: string } | null;
  from?: string;
  new: boolean;
}

async function start(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> = {}, dir = tempDir(t)): Promise<{ running: RunningApp; dir: string; lines: string[] }> {
  const path = writeApp(dir, noticeApp());
  const { lines, log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), log, timeouts: { pageGraceMs: 0 }, ...options });
  t.after(() => running.close());
  return { running, dir, lines };
}

/** Opens a page that says `says` in the address of its stream and the app on it, allowing what a sheet asks. */
async function openPage(t: Parameters<typeof tempDir>[0], url: string, says: string): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(url, says);
  t.after(() => page.close());
  await page.waitFor(() => page.open('approve').length > 0 || ['ready', 'failed', 'declined', 'unanswered'].includes(String(page.status?.['state'])), 20_000, 'the sheet or the app');
  for (const req of page.open('approve')) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await page.answer(req['id'], answer);
  }
  await page.ready();
  return page;
}

/** Every notification the host showed on a page, in the order it was sent. */
function shownOn(page: HeadlessPage): Shown[] {
  return page.host.filter((m) => m.type === 'notifications').flatMap((m) => m['added'] as Shown[]);
}

async function press(page: HeadlessPage, id: string): Promise<void> {
  const r = await page.session!.event(byId(page.tree(), id).key, 'press', {});
  assert.equal(r.ok, true, `pressing ${id}`);
}

function text(page: HeadlessPage, id: string): string {
  return String(byId(page.tree(), id).props['value']);
}

async function notices(page: HeadlessPage, body: Record<string, unknown>): Promise<{ status: number; value: unknown }> {
  const r = await page.post('notifications', JSON.stringify({ connection: page.connection, ...body }));
  let value: unknown;
  try {
    value = JSON.parse(r.body);
  } catch {
    value = r.body;
  }
  return { status: r.status, value };
}

/** Waits a moment longer than the host gathers notifications for, so that a message that was going to come has come. */
const quiet = (): Promise<void> => new Promise((r) => setTimeout(r, 400));

test('a page says that it shows notifications in the address of its stream, and afterwards', () => {
  assert.deepEqual(abilitiesSaid('notify'), { position: false, clipboardWrite: false, clipboardRead: false, notify: true });
  assert.equal(abilitiesSaid('position+copy+paste+notify')?.notify, true);
  assert.equal(abilitiesSaid('notify+notify'), undefined, 'each word once');
  assert.equal(abilitiesSaid('notifications'), undefined);
  assert.equal(readAbilities({ notify: true }).notify, true);
  assert.equal(readAbilities({ notify: 'yes' }).notify, false, 'only a plain true counts');
});

test('a notification is shown on the pages of its person that say notify, and on no other page; sendTo reaches the other person only', async (t) => {
  const { running } = await start(t, { people: [ANA, BEA] });
  const ana = await openPage(t, addressOf(running, 'ana'), 'notify');
  const anaSilent = await openPage(t, addressOf(running, 'ana'), '');
  const bea = await openPage(t, addressOf(running, 'bea'), 'notify');

  await press(ana, 'remind');
  await ana.waitFor(() => shownOn(ana).length === 1, 10_000, 'the notification on Ana\'s page');
  const [n] = shownOn(ana);
  assert.equal(n!.title, TITLE);
  assert.equal(n!.body, BODY, 'the words travel as the app wrote them; the page shows them as text');
  assert.equal(n!.opens, true);
  assert.equal(n!.agent, null);
  assert.equal(n!.new, true);
  assert.equal(n!.from, undefined, 'sent to herself: no sender is named');
  const message = ana.host.find((m) => m.type === 'notifications')!;
  assert.equal(/viewInput|"item"/.test(JSON.stringify(message)), false, "the view and its input stay with the host");
  await quiet();
  assert.equal(shownOn(anaSilent).length, 0, 'a page that does not say notify is sent none');
  assert.equal(shownOn(bea).length, 0, "Bea is never shown Ana's own");

  // sendTo: Bea's page, not the sender's.
  await press(ana, 'bea');
  await bea.waitFor(() => shownOn(bea).length === 1, 10_000, 'the notification on Bea\'s page');
  assert.equal(shownOn(bea)[0]!.from, 'Ana', 'it says whose behalf it was sent on');
  await quiet();
  assert.equal(shownOn(ana).length, 1, 'the sender is not shown what she sent to Bea');
  assert.equal(shownOn(anaSilent).length, 0);

  // Whom sendTo may reach: the people of the instance, and nobody else.
  await press(ana, 'stranger');
  await ana.treeWhere(() => text(ana, 'problem').startsWith('problem capability'));
  assert.match(text(ana, 'problem'), /cannot be notified/);
  await quiet();
  assert.equal(shownOn(ana).length + shownOn(bea).length, 2, 'a notification to someone who is not one of the people is shown to nobody');

  // Each reads only their own.
  const anaList = (await notices(ana, { do: 'list' })).value as { items: Shown[]; unseen: number };
  const beaList = (await notices(bea, { do: 'list' })).value as { items: Shown[]; unseen: number };
  assert.deepEqual(anaList.items.map((x) => x.title), [TITLE]);
  assert.deepEqual(beaList.items.map((x) => x.title), ['Look at this']);
  assert.equal((await notices(bea, { do: 'open', id: n!.id })).status, 409, "Bea cannot open Ana's");
  assert.equal((await notices(bea, { do: 'dismiss', id: n!.id })).status, 204);
  assert.equal(((await notices(ana, { do: 'list' })).value as { unseen: number }).unseen, 1, "Bea cannot mark Ana's seen");
});

test('send returns before any page is told: the result of the press arrives before the notification', async (t) => {
  const { running } = await start(t);
  const ana = await openPage(t, running.url, 'notify');
  const from = ana.arrivals.length;
  await press(ana, 'remind');
  await ana.waitFor(() => shownOn(ana).length === 1, 10_000, 'the notification');
  const after = ana.arrivals.slice(from);
  const result = after.findIndex((a) => a.event === 'view' && a.data.includes('"type":"result"'));
  const shown = after.findIndex((a) => a.event === 'host' && a.data.includes('"type":"notifications"'));
  assert.ok(result >= 0 && shown > result, `the press had its result (${result}) before the page was told (${shown})`);
});

test('with no page that shows notifications it waits, is shown when one opens, and still after the host stopped and started again', async (t) => {
  const dir = tempDir(t);
  const first = await start(t, {}, dir);
  const silent = await openPage(t, first.running.url, '');
  await press(silent, 'remind');
  await silent.treeWhere(() => text(silent, 'sent') === 'sent 1');
  await quiet();
  assert.equal(shownOn(silent).length, 0);
  silent.close();
  const later = await HeadlessPage.open(first.running.url, 'notify');
  t.after(() => later.close());
  await later.waitFor(() => shownOn(later).length === 1, 10_000, 'the waiting notification');
  later.close();
  await first.running.close();
  const kept = JSON.parse(readFileSync(join(dir, 'data', 'apps', 'com.example.reminders', 'notifications.json'), 'utf8')) as { people: { to: string; items: { title: string; seen: boolean }[] }[] };
  assert.deepEqual(kept.people.map((p) => [p.to, p.items.map((i) => [i.title, i.seen])]), [['local-user', [[TITLE, false]]]]);

  // Started again on the same data directory: still waiting, still shown.
  const second = await start(t, {}, dir);
  const again = await HeadlessPage.open(second.running.url, 'notify');
  t.after(() => again.close());
  await again.waitFor(() => shownOn(again).length === 1, 10_000, 'the notification after the restart');
  const id = shownOn(again)[0]!.id;
  // Seen on a page that shows notifications: kept so.
  assert.equal((await notices(again, { do: 'seen', ids: [id] })).status, 204);
  again.close();
  await second.running.close();
  const third = await start(t, {}, dir);
  const once = await HeadlessPage.open(third.running.url, 'notify');
  t.after(() => once.close());
  await quiet();
  assert.equal(shownOn(once).length, 0, 'a notification seen is not shown again');
  const list = (await notices(once, { do: 'list' })).value as { items: Shown[]; unseen: number };
  assert.deepEqual(list.items.map((x) => [x.title, x.new]), [[TITLE, false]]);
  assert.equal(list.unseen, 0);
});

test('a page that says notify only after it connected is shown what waits then; only such a page says what was seen', async (t) => {
  const { running } = await start(t);
  const ana = await openPage(t, running.url, '');
  await press(ana, 'remind');
  await quiet();
  assert.equal(shownOn(ana).length, 0);
  const id = ((await notices(ana, { do: 'list' })).value as { items: Shown[] }).items[0]!.id;
  assert.equal((await notices(ana, { do: 'seen', ids: [id] })).status, 409, 'a page that does not show notifications does not say they were seen');
  assert.equal((await ana.post(`device/${ana.connection}`, JSON.stringify({ notify: true }))).status, 204);
  await ana.waitFor(() => shownOn(ana).length === 1, 10_000, 'what waits');
});

test('seen and cleared are kept per person, and every page of the person is told', async (t) => {
  const { running } = await start(t, { people: [ANA, BEA] });
  const ana = await openPage(t, addressOf(running, 'ana'), 'notify');
  const ana2 = await openPage(t, addressOf(running, 'ana'), 'notify');
  const bea = await openPage(t, addressOf(running, 'bea'), 'notify');
  await press(ana, 'remind');
  await press(ana, 'bea');
  await ana2.waitFor(() => shownOn(ana2).length === 1, 10_000, "Ana's second page");
  await bea.waitFor(() => shownOn(bea).length === 1, 10_000, "Bea's page");
  const mine = shownOn(ana)[0]!.id;
  assert.equal((await notices(ana, { do: 'dismiss', id: mine })).status, 204);
  await ana2.waitFor(() => ana2.host.some((m) => m.type === 'notificationsSeen' && (m['ids'] as string[]).includes(mine)), 10_000, 'the other page told');
  assert.equal(bea.host.some((m) => m.type === 'notificationsSeen'), false);
  assert.equal(((await notices(bea, { do: 'list' })).value as { unseen: number }).unseen, 1, "Bea's is still new");
  assert.equal(((await notices(ana, { do: 'list' })).value as { unseen: number }).unseen, 0);
  // Bea clears hers; Ana's stay.
  assert.equal((await notices(bea, { do: 'clear' })).status, 204);
  await bea.waitFor(() => bea.host.some((m) => m.type === 'notificationsCleared'), 10_000, 'Bea told');
  assert.equal(((await notices(bea, { do: 'list' })).value as { items: unknown[] }).items.length, 0);
  assert.equal(((await notices(ana, { do: 'list' })).value as { items: unknown[] }).items.length, 1);
  assert.equal(ana.host.some((m) => m.type === 'notificationsCleared'), false);
});

test('Open shows the view a notification names with its input, and the start view when the view does not exist or the input does not fit', async (t) => {
  const { running } = await start(t);
  const ana = await openPage(t, running.url, 'notify');
  const current = (): string => ana.tree().views.at(-1)?.view ?? '';
  for (const id of ['remind', 'nowhere', 'unfit']) await press(ana, id);
  await ana.waitFor(() => shownOn(ana).length === 3, 10_000, 'three notifications');
  const byTitle = new Map(shownOn(ana).map((n) => [n.title, n]));
  assert.equal(byTitle.get('Nowhere')!.opens, true);

  assert.equal((await notices(ana, { do: 'open', id: byTitle.get(TITLE)!.id })).status, 200);
  await ana.treeWhere(() => current() === 'item');
  assert.equal(String(nodes(ana.tree()).find((n) => n.id === 'which')?.props['value']), 'item rent');
  // On top of what was open, as a navigate step: going back shows it again.
  assert.equal((await ana.session!.back()).ok, true);
  await ana.treeWhere(() => current() === 'home');
  assert.equal((await notices(ana, { do: 'open', id: byTitle.get(TITLE)!.id })).status, 200, 'one opened already can be opened again from the list');
  await ana.treeWhere(() => current() === 'item');

  assert.equal((await notices(ana, { do: 'open', id: byTitle.get('Nowhere')!.id })).status, 200);
  await ana.treeWhere(() => current() === 'home');
  await press(ana, 'remind');
  await ana.waitFor(() => shownOn(ana).length === 4, 10_000, 'a fourth');
  await notices(ana, { do: 'open', id: shownOn(ana)[3]!.id });
  await ana.treeWhere(() => current() === 'item');
  assert.equal((await notices(ana, { do: 'open', id: byTitle.get('Unfit')!.id })).status, 200);
  await ana.treeWhere(() => current() === 'home');
  // Opened is seen.
  const list = (await notices(ana, { do: 'list' })).value as { items: Shown[] };
  assert.deepEqual(list.items.filter((x) => x.new).map((x) => x.title), []);
});

test("an agent's notification says which agent started it", async (t) => {
  const { running } = await start(t, { agent: true });
  const ana = await openPage(t, running.url, 'notify');
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  const r = await client.callTool({ name: 'remind', arguments: {} });
  assert.notEqual(r.isError, true);
  await ana.waitFor(() => shownOn(ana).length === 1, 10_000, "the agent's notification");
  assert.deepEqual(shownOn(ana)[0]!.agent, { id: 'local-agent', name: 'Agent' });
});

test('a page that opens is shown at most twenty in one message and told how many more; what is kept is bounded per person', async (t) => {
  const { running } = await start(t);
  const ana = await openPage(t, running.url, '');
  for (let i = 0; i < 25; i++) await press(ana, 'remind');
  await ana.treeWhere(() => text(ana, 'sent') === 'sent 25');
  const page = await HeadlessPage.open(running.url, 'notify');
  t.after(() => page.close());
  await page.waitFor(() => page.host.some((m) => m.type === 'notifications'), 10_000, 'the notifications');
  const m = page.host.find((x) => x.type === 'notifications') as HostMessage;
  assert.equal((m['added'] as unknown[]).length, 20);
  assert.equal(m['more'], 5);
});

function sent(i: number, to = 'ana', body = ''): Notification {
  return { id: `n${i}`, at: new Date(Date.UTC(2026, 10, 25, 9, 0, i)).toISOString(), app: { id: 'a', instance: 'i' }, alias: 'notify', from: { id: to, kind: 'person' } as never, agent: null, to, kind: 'self', title: `t${i}`, ...(body === '' ? {} : { body }), urgency: 'normal' };
}

test('the store keeps to the bounds of the provider\'s outbox: the oldest of the same person go first, then the person notified least recently', () => {
  assert.deepEqual({ ...NOTIFICATION_BOUNDS }, { perRecipient: 200, recipientBytes: 256 * 1024, instanceBytes: 1024 * 1024, maxRecipients: 1000 });
  const store = new NotificationStore({ perRecipient: 3, maxRecipients: 2 });
  for (let i = 1; i <= 5; i++) store.add(sent(i));
  assert.deepEqual(store.list('ana').map((n) => n.title), ['t5', 't4', 't3']);
  store.add(sent(6, 'bea'));
  store.add(sent(7, 'cy'));
  assert.deepEqual(store.list('ana'), [], 'the person notified least recently went');
  assert.deepEqual(store.list('cy').map((n) => n.title), ['t7']);
  const bytes = new NotificationStore({ recipientBytes: 1200 });
  for (let i = 1; i <= 4; i++) bytes.add(sent(i, 'ana', 'x'.repeat(400)));
  assert.ok(bytes.list('ana').length < 4 && bytes.list('ana')[0]!.title === 't4', 'within the bytes of one person');
  assert.equal(bytes.add(sent(9, 'ana', 'x'.repeat(4000))), undefined, 'one larger than a person\'s share is not kept');
  // What is written reads back, and anything else is refused.
  const copy = new NotificationStore();
  copy.restore(JSON.parse(JSON.stringify(store.snapshot())));
  assert.deepEqual(copy.list('cy'), store.list('cy'));
  assert.throws(() => copy.restore({ format: 'oad-host-notifications', version: 1, people: [{ to: 'ana', items: [{ id: 'x' }] }] }));
  assert.throws(() => copy.restore({ format: 'oad-host-notifications', version: 1, people: [{ to: 'ana', items: [{ ...sent(1, 'bea'), seen: false }] }] }), 'kept for another person than its own');
  assert.deepEqual(copy.list('cy'), store.list('cy'), 'a refused file changes nothing');
});

test('a notifications file that cannot be read stops the start and is not replaced', async (t) => {
  const dir = tempDir(t);
  const first = await start(t, {}, dir);
  await first.running.close();
  const file = join(dir, 'data', 'apps', 'com.example.reminders', 'notifications.json');
  writeFileSync(file, '{"format":"oad-host-notifications","version":1,"people":"no"}');
  const path = writeApp(dir, noticeApp());
  await assert.rejects(runApp({ definition: path, data: join(dir, 'data'), log: () => {} }), /notifications\.json/);
  assert.equal(existsSync(file) && readFileSync(file, 'utf8').includes('"no"'), true);
});
