import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ManualClock } from '@openappdefinition/runtime';
import { runApp } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { HeadlessPage, byId, counterDefinition, countText, logger, tempDir, writeApp } from './helpers.ts';

async function start(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> = {}, definition = counterDefinition()): Promise<{ running: RunningApp; lines: string[]; dir: string; path: string }> {
  const dir = tempDir(t);
  const path = writeApp(dir, definition);
  const { lines, log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), log, ...options });
  t.after(() => running.close());
  return { running, lines, dir, path };
}

/** Opens a page and approves whatever the app asks for at start. */
async function approvedPage(running: RunningApp): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(running.url);
  const req = await page.nextRequest('approve');
  const requests = req['requests'] as { name: string; part: string[] }[];
  const answer: Record<string, unknown> = {};
  for (const r of requests) answer[[...r.part, r.name].join('.')] = {};
  assert.equal(await page.answer(req['id'], answer), 204);
  await page.ready();
  return page;
}

test('a headless page receives the tree, presses and types, and sees the tree change', async (t) => {
  const { running, lines } = await start(t);
  const page = await approvedPage(running);
  t.after(() => page.close());
  assert.deepEqual(await running.ready, { ok: true });
  const session = page.session!;
  assert.equal(countText(page.tree()), 'Count 0');
  assert.deepEqual(await session.event(byId(page.tree(), 'bump').key, 'press', {}), { ok: true });
  await page.treeWhere((tree) => countText(tree) === 'Count 1');
  assert.deepEqual(await session.input(byId(page.tree(), 'note').key, 'value', 'hello'), { ok: true });
  await page.treeWhere((tree) => byId(tree, 'note').props['value'] === 'hello');
  // The host status names the app as the app's own claim, with its description.
  assert.deepEqual(page.status?.['app'], { name: 'Counter', description: 'Counts presses.' });
  assert.ok(lines.some((l) => l.startsWith('listening on http://127.0.0.1:')));
  const token = new URL(running.url).pathname.split('/')[1]!;
  assert.ok(lines.every((l) => !l.includes(token)), 'the access token never reaches the log');
  assert.ok(lines.every((l) => !l.includes('hello')), 'input values never reach the log');
});

test('the page address carries the token and the log names it only when asked', async (t) => {
  const { running, lines } = await start(t, { logUrl: true });
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/);
  assert.ok(lines.includes(`listening on ${running.url}`));
});

test('a reload resumes the session and shows a request that is still waiting', async (t) => {
  const { running } = await start(t);
  const first = await approvedPage(running);
  await first.session!.event(byId(first.tree(), 'bump').key, 'press', {});
  await first.treeWhere((tree) => countText(tree) === 'Count 1');
  // Pressing reset asks for confirmation; the page goes away before answering.
  const pressed = first.session!.event(byId(first.tree(), 'reset').key, 'press', {});
  await first.nextRequest('confirm');
  first.close();
  void pressed;
  const second = await HeadlessPage.open(running.url);
  t.after(() => second.close());
  const shown = await second.nextRequest('confirm');
  assert.equal((shown['prompt'] as { action: string }).action, 'reset');
  await second.ready();
  assert.equal(countText(second.tree()), 'Count 1');
  assert.equal(await second.answer(shown['id'], true), 204);
  await second.treeWhere((tree) => countText(tree) === 'Count 0');
});

test('confirmation: yes runs the action, no and silence do not, and each request is answered once', async (t) => {
  const { running } = await start(t, { timeouts: { confirmMs: 600 } });
  const page = await approvedPage(running);
  t.after(() => page.close());
  const s = page.session!;
  const key = (id: string): string => byId(page.tree(), id).key;
  await s.event(key('bump'), 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 1');

  const declined = s.event(key('reset'), 'press', {});
  const ask = await page.nextRequest('confirm');
  assert.deepEqual(ask['principal'], { id: 'local-user', kind: 'person', name: 'You', roles: [], onBehalfOf: null });
  assert.equal(await page.answer(ask['id'], false), 204);
  assert.equal(await page.answer(ask['id'], true), 409, 'an answered request takes no second answer');
  const r1 = await declined;
  assert.equal(r1.ok, false);
  assert.equal(countText(page.tree()), 'Count 1');

  const malformed = s.event(key('reset'), 'press', {});
  const ask2 = await page.nextRequest('confirm');
  assert.equal(await page.answer(ask2['id'], 'yes'), 204);
  assert.equal((await malformed).ok, false, 'only true confirms');

  const silent = s.event(key('reset'), 'press', {});
  await page.nextRequest('confirm');
  const r3 = await silent;
  assert.equal(r3.ok, false, 'no answer in time is a refusal');
  assert.equal(countText(page.tree()), 'Count 1');

  const yes = s.event(key('reset'), 'press', {});
  const ask4 = await page.nextRequest('confirm');
  assert.equal(await page.answer(ask4['id'], true), 204);
  assert.deepEqual(await yes, { ok: true });
  await page.treeWhere((tree) => countText(tree) === 'Count 0');
  assert.equal(await page.answer('not-an-id', true), 409);
});

const requiredNotify = (): Record<string, unknown> => {
  const def = counterDefinition();
  (def['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['required'] = true;
  (def['capabilities'] as Record<string, Record<string, unknown>>)['notify']!['required'] = true;
  return def;
};

test('approval: a refused required permission fails the load and the page is told why', async (t) => {
  const { running } = await start(t, {}, requiredNotify());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], { tellMe: false, spinning: {} }), 204);
  const ready = await running.ready;
  assert.equal(ready.ok, false);
  assert.equal(!ready.ok && ready.error.code, 'host.load');
  await page.waitFor(() => page.status?.['state'] === 'failed');
  assert.match(String(page.status?.['message']), /tellMe/);
  const report = await page.post('info/report', '', {});
  assert.equal(report.status, 404, 'info is read with GET only');
});

test('approval: a decision that widens a request counts as a decline', async (t) => {
  const { running } = await start(t, {}, requiredNotify());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], { tellMe: { scopes: ['notify.self', 'notify.others'] }, spinning: {} }), 204);
  const ready = await running.ready;
  assert.equal(ready.ok, false);
});

test('approval: with no page within the time allowed everything is declined', async (t) => {
  const { running, lines } = await start(t, { timeouts: { approvalMs: 300 } }, requiredNotify());
  const ready = await running.ready;
  assert.equal(ready.ok, false);
  assert.ok(lines.some((l) => l.includes('not answered in time')));
});

test('approval: optional permissions declined still open the app', async (t) => {
  const { running } = await start(t);
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], {}), 204);
  assert.deepEqual(await running.ready, { ok: true });
  await page.ready();
});

test('a second run asks for no approvals', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  const first = await runApp({ definition: path, data });
  const page = await approvedPage(first);
  await page.session!.event(byId(page.tree(), 'bump').key, 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 1');
  page.close();
  await first.close();
  await first.closed;
  const second = await runApp({ definition: path, data });
  t.after(() => second.close());
  assert.deepEqual(await second.ready, { ok: true }, 'the app opens without a page: nothing new to approve');
  const again = await HeadlessPage.open(second.url);
  t.after(() => again.close());
  await again.ready();
  assert.equal(countText(again.tree()), 'Count 1');
  assert.equal(again.open('approve').length, 0);
});

test('info endpoints give the explanation, the report and the audit log', async (t) => {
  const { running } = await start(t);
  const page = await approvedPage(running);
  t.after(() => page.close());
  const get = async (what: string): Promise<unknown> => {
    const { raw } = await import('./helpers.ts');
    const r = await raw(page.port, { path: `${page.url.pathname}info/${what}` });
    assert.equal(r.status, 200, what);
    assert.match(String(r.headers['content-type']), /^application\/json/);
    return JSON.parse(r.body);
  };
  const explanation = (await get('explanation')) as { sections?: unknown[] };
  assert.ok(Array.isArray(explanation.sections));
  const report = (await get('report')) as { ok: boolean; items: unknown[] };
  assert.equal(report.ok, true);
  const audit = (await get('audit')) as { records: { kind: string }[] };
  assert.ok(audit.records.some((r) => r.kind === 'grant.issue'));
});

test('a clock passed in drives the app, its grants and its audit log, and a malformed one is refused', async (t) => {
  const definition = counterDefinition();
  const home = (definition['surfaces'] as { visual: { views: { home: { body: { children: { props: Record<string, unknown> }[] } } } } }).visual.views.home;
  home.body.children[0]!.props['value'] = '=env.now';
  const clock = new ManualClock('2030-01-02T03:04:05Z');
  const { running } = await start(t, { clock }, definition);
  const page = await approvedPage(running);
  t.after(() => page.close());
  assert.equal(countText(page.tree()), '2030-01-02T03:04:05Z');
  clock.advance(60_000);
  await page.treeWhere((tree) => countText(tree) === '2030-01-02T03:05:05Z');
  const { raw } = await import('./helpers.ts');
  const audit = JSON.parse((await raw(page.port, { path: `${page.url.pathname}info/audit` })).body) as { records: { kind: string; at: string; data: { grant?: { issuedAt?: string } } }[] };
  const issued = audit.records.find((r) => r.kind === 'grant.issue');
  assert.equal(issued?.at, '2030-01-02T03:04:05Z');
  assert.equal(issued?.data.grant?.issuedAt, '2030-01-02T03:04:05Z');
  await assert.rejects(
    start(t, { clock: { now: () => '2030-01-01T00:00:00Z' } as never }),
    (e: Error & { code?: string }) => e.code === 'host.options',
  );
});

test('close stops the server, ends the page streams and resolves closed', async (t) => {
  const { running } = await start(t);
  const page = await approvedPage(running);
  await running.close();
  await running.closed;
  await page.waitFor(() => page.ended, 5000, 'the stream to end');
  const { raw } = await import('./helpers.ts');
  await assert.rejects(raw(page.port, { path: page.url.pathname }));
});
