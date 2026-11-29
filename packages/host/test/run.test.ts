import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ManualClock } from '@openappdefinition/runtime';
import { runApp, validateDecisions } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { HeadlessPage, byId, counterDefinition, countText, logger, raw, tempDir, writeApp } from './helpers.ts';

async function start(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> = {}, definition = counterDefinition()): Promise<{ running: RunningApp; lines: string[]; dir: string; path: string }> {
  const dir = tempDir(t);
  const path = writeApp(dir, definition);
  const { lines, log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), log, ...options });
  t.after(() => running.close());
  return { running, lines, dir, path };
}

/** Opens the owner's page; the counter asks for nothing as it opens, since all it asks for is optional. */
async function approvedPage(running: RunningApp): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(running.url);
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
  assert.ok(lines.some((l) => /^listening for You \(owner\) at http:\/\/127\.0\.0\.1:\d+$/.test(l)));
  const token = new URL(running.url).pathname.split('/')[1]!;
  assert.ok(lines.every((l) => !l.includes(token)), 'the access token never reaches the log');
  assert.ok(lines.every((l) => !l.includes('hello')), 'input values never reach the log');
});

test('the page is the app: its name as the title, its icon and manifest, and what the shell needs first', async (t) => {
  const definition = counterDefinition();
  (definition['meta'] as Record<string, unknown>)['name'] = 'Counter\u001b[2J <b>&</b>';
  (definition['meta'] as Record<string, unknown>)['icon'] = 'home';
  const { running } = await start(t, {}, definition);
  const url = new URL(running.url);
  const port = Number(url.port);
  const page = await raw(port, { path: url.pathname });
  assert.equal(page.status, 200);
  // The name is cleaned as for a terminal and escaped as HTML: no markup and no escape sequence reaches the title.
  assert.match(page.body, /<title>Counter &#60;b&#62;&#38;&#60;\/b&#62;<\/title>/);
  assert.match(page.body, /<link rel="manifest" href="manifest.webmanifest">/);
  assert.match(page.body, /<link rel="icon" href="icon.svg" type="image\/svg\+xml">/);
  // The data block is JSON that cannot close its element, and it is never run.
  const block = /<script type="application\/json" id="oad-app">([^<]*)<\/script>/.exec(page.body);
  assert.ok(block !== null);
  const data = JSON.parse(block[1]!) as Record<string, unknown>;
  assert.equal(data['you'], 'local-user');
  assert.equal(data['icon'], 'home');
  assert.deepEqual(data['sections'], []);
  assert.equal(data['developer'], false);
  assert.ok(!page.body.includes('Running on this computer'));
  assert.match(String(page.headers['content-security-policy']), /manifest-src 'self'/);
  assert.match(String(page.headers['content-security-policy']), /font-src 'self'/);
  const manifest = await raw(port, { path: `${url.pathname}manifest.webmanifest` });
  assert.equal(manifest.status, 200);
  assert.match(String(manifest.headers['content-type']), /^application\/manifest\+json/);
  const m = JSON.parse(manifest.body) as Record<string, unknown>;
  assert.equal(m['start_url'], './');
  assert.equal(m['display'], 'standalone');
  const icon = await raw(port, { path: `${url.pathname}icon.svg` });
  assert.equal(icon.status, 200);
  assert.match(String(icon.headers['content-type']), /^image\/svg\+xml/);
  assert.match(icon.body, /^<svg [^>]*><rect [^>]*\/><path d="M4 11l8-7/);
  for (const font of ['InterVariable.woff2', 'SpaceGrotesk-Variable.woff2']) {
    const f = await raw(port, { path: `${url.pathname}oad/fonts/${font}` });
    assert.equal(f.status, 200, font);
    assert.equal(f.headers['content-type'], 'font/woff2');
    assert.ok(Number(f.headers['content-length']) > 10_000);
  }
});

test('the page script is the shell alone: no host bar, no mode switch, no confirmation dialog of the host', async () => {
  const { pageBundle } = await import('../src/page.ts');
  const { script, needs } = await pageBundle();
  assert.deepEqual(needs, []);
  for (const gone of ['Running on this computer', 'Resolution report', 'info/explanation']) assert.ok(!script.includes(gone), gone);
});

test('the person confirms their own act at the control, in the tree, and a reload keeps the question', async (t) => {
  const { running } = await start(t);
  const page = await approvedPage(running);
  const s = page.session!;
  const key = (id: string): string => byId(page.tree(), id).key;
  await s.event(key('bump'), 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 1');

  const declined = s.event(key('reset'), 'press', {});
  const asked = await page.treeWhere((tree) => tree.questions.length === 1);
  const q = asked.questions[0]!;
  assert.equal(q.kind, 'event');
  assert.equal(q.action, 'reset');
  assert.equal(page.open().length, 0, 'the host puts no request of its own');
  assert.deepEqual(await s.answer(q.id, false), { ok: true });
  assert.equal((await declined).ok, false);
  assert.equal(countText(page.tree()), 'Count 1');

  // The page goes away while a question waits; a reload within the grace period finds it in the tree.
  const pressed = s.event(key('reset'), 'press', {});
  await page.treeWhere((tree) => tree.questions.length === 1);
  page.close();
  void pressed;
  const second = await HeadlessPage.open(running.url);
  t.after(() => second.close());
  await second.ready();
  const shown = await second.treeWhere((tree) => tree.questions.length === 1);
  assert.deepEqual(await second.session!.answer(shown.questions[0]!.id, true), { ok: true });
  await second.treeWhere((tree) => countText(tree) === 'Count 0');
});

const requiredNotify = (): Record<string, unknown> => {
  const def = counterDefinition();
  (def['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['required'] = true;
  (def['capabilities'] as Record<string, Record<string, unknown>>)['notify']!['required'] = true;
  return def;
};

test('approval: what the app needs is asked of the owner in one sheet as it opens', async (t) => {
  const { running } = await start(t, {}, requiredNotify());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  assert.equal(req['moment'], 'load');
  const requests = req['requests'] as { key: string; askedOf: { id: string } }[];
  assert.deepEqual(requests.map((r) => r.key), ['tellMe']);
  assert.equal(requests[0]!.askedOf.id, 'local-user');
  assert.equal(await page.answer(req['id'], { tellMe: {} }), 204);
  assert.equal(await page.answer(req['id'], { tellMe: {} }), 409, 'an answered request takes no second answer');
  assert.deepEqual(await running.ready, { ok: true });
  await page.ready();
});

test('approval: a declined required permission is not a dead end for the owner, who can turn it on and open', async (t) => {
  const { running } = await start(t, {}, requiredNotify());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], { tellMe: false }), 204);
  const ready = await running.ready;
  assert.equal(ready.ok, false);
  assert.equal(!ready.ok && ready.error.code, 'host.load');
  const status = await page.state(['declined']);
  const declined = status['declined'] as { requests: { key: string }[]; others: boolean };
  assert.deepEqual(declined.requests.map((r) => r.key), ['tellMe']);
  assert.equal(declined.others, false);
  // Only what was declined can be turned on, and only by a list of its keys.
  assert.equal((await page.post('reopen', JSON.stringify({ allow: ['spinning'] }))).status, 409);
  assert.equal((await page.post('reopen', JSON.stringify({ allow: 'tellMe' }))).status, 409);
  const opened = await page.post('reopen', JSON.stringify({ allow: ['tellMe'] }));
  assert.equal(opened.status, 200);
  assert.equal((JSON.parse(opened.body) as { state: string }).state, 'ready');
  await page.ready();
  assert.equal(countText(page.tree()), 'Count 0');
  assert.equal((await page.post('reopen', JSON.stringify({ allow: ['tellMe'] }))).status, 409, 'nothing is left to turn on');
});

test('approval: only an explicit false declines; a request left out or answered with anything else stays unanswered', () => {
  const requests = ['a', 'b', 'c', 'd', 'twice', 'twice'].map((name) => ({ name, part: [], target: { capability: 'notify' }, scopes: ['notify.self'] })) as never[];
  const told: number[] = [];
  const out = validateDecisions(requests, { a: false, b: {}, c: 'yes', twice: false }, (n) => told.push(n));
  assert.deepEqual(out, { a: false, b: {} }, 'd is left out, c is malformed, and two requests with one key are neither answered');
  assert.deepEqual(told, [1]);
  assert.deepEqual(validateDecisions(requests, {}), {}, 'an empty answer decides nothing');
  assert.deepEqual(validateDecisions(requests, 'nonsense'), {});
});

test('approval: a decision that widens a request, or is not a decision at all, leaves it unanswered and is logged without its content', async (t) => {
  const { running, lines } = await start(t, {}, requiredNotify());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], { tellMe: { scopes: ['notify.self', 'notify.others', 'notify.everyone'] } }), 204);
  const ready = await running.ready;
  assert.equal(ready.ok, false);
  await page.state(['unanswered']);
  assert.ok(lines.includes('an answer to a permission review held 1 value that is neither a decline nor a narrowing of the request, so it stays unanswered'));
  assert.ok(!lines.some((l) => l.includes('notify.others')), 'the value itself is never logged');
  assert.equal((await page.post('reopen', '{}')).status, 200);
  const again = await page.nextRequest('approve');
  assert.equal(await page.answer(again['id'], { tellMe: 'yes please' }), 204);
  await page.state(['unanswered']);
  assert.equal(lines.filter((l) => l.startsWith('an answer to a permission review held 1 value')).length, 2);
});

test('approval: closing the sheet as the app opens decides nothing; the sheet is shown again on request, on a reload and on the next run', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, requiredNotify());
  const data = join(dir, 'data');
  const { lines, log } = logger();
  const first = await runApp({ definition: path, data, log });
  const page = await HeadlessPage.open(first.url);
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], {}), 204);
  assert.equal((await page.state(['unanswered', 'declined', 'failed']))['state'], 'unanswered', 'not the declined state');
  assert.equal((await first.ready).ok, false);
  assert.ok(lines.includes('permissions reviewed by You: 0 given, 0 declined, 1 left unanswered'));
  // The one control on the notice: the sheet is shown again.
  assert.equal((await page.post('reopen', JSON.stringify({ allow: ['tellMe'] }))).status, 409, 'nothing stands declined');
  const shown = await page.post('reopen', '{}');
  assert.equal(shown.status, 200);
  const second = await page.nextRequest('approve');
  assert.notEqual(second['id'], req['id']);
  assert.equal(await page.answer(second['id'], {}), 204);
  await page.state(['unanswered']);
  // A reload shows it again.
  page.close();
  const reloaded = await HeadlessPage.open(first.url);
  const third = await reloaded.nextRequest('approve');
  assert.equal(await reloaded.answer(third['id'], {}), 204);
  await reloaded.state(['unanswered']);
  reloaded.close();
  await first.close();
  // And so does the next run, where answering it opens the app.
  const next = await runApp({ definition: path, data, log });
  t.after(() => next.close());
  const page2 = await HeadlessPage.open(next.url);
  t.after(() => page2.close());
  const fourth = await page2.nextRequest('approve');
  assert.deepEqual((fourth['requests'] as { key: string }[]).map((r) => r.key), ['tellMe']);
  assert.equal(await page2.answer(fourth['id'], { tellMe: {} }), 204);
  await page2.ready();
  assert.deepEqual(await next.ready, { ok: true });
  assert.equal((await page2.post('reopen', '{}')).status, 409, 'nothing to show again once the app is open');
});

test('approval: an explicit decline as the app opens stands across a restart, and the sheet is not shown again', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, requiredNotify());
  const data = join(dir, 'data');
  const first = await runApp({ definition: path, data });
  const page = await HeadlessPage.open(first.url);
  await page.answer((await page.nextRequest('approve'))['id'], { tellMe: false });
  await page.state(['declined']);
  page.close();
  await first.close();
  const next = await runApp({ definition: path, data });
  t.after(() => next.close());
  const page2 = await HeadlessPage.open(next.url);
  t.after(() => page2.close());
  const status = await page2.state(['declined', 'unanswered', 'ready']);
  assert.equal(status['state'], 'declined');
  assert.equal(page2.open('approve').length, 0);
  assert.equal((await page2.post('reopen', '{}')).status, 409);
});

test('approval: closing the prompt at a call refuses that call once and the next press asks again; "No thanks" declines for good, across a restart', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, tellDefinition());
  const data = join(dir, 'data');
  const first = await runApp({ definition: path, data });
  const page = await approvedPage(first);
  const press = (p: HeadlessPage): Promise<unknown> => p.session!.event(byId(p.tree(), 'tell').key, 'press', {});
  let pressed = press(page);
  let req = await page.nextRequest('approve');
  assert.equal(req['moment'], 'call');
  assert.equal(await page.answer(req['id'], {}), 204);
  assert.equal(((await pressed) as { error?: { code: string } }).error?.code, 'grant.denied', 'the call is refused this once');
  pressed = press(page);
  req = await page.nextRequest('approve');
  assert.equal(req['moment'], 'call', 'the next press asks again');
  assert.equal(await page.answer(req['id'], { tellMe: 'sure' }), 204);
  assert.equal(((await pressed) as { error?: { code: string } }).error?.code, 'grant.denied', 'a malformed answer refuses the call and decides nothing');
  pressed = press(page);
  req = await page.nextRequest('approve');
  const perms = async (p: HeadlessPage): Promise<string | undefined> => ((await p.info('permissions')).value as { key: string; status: string }[]).find((x) => x.key === 'tellMe')?.status;
  assert.equal(await perms(page), 'unanswered');
  assert.equal(await page.answer(req['id'], { tellMe: false }), 204);
  assert.equal(((await pressed) as { error?: { code: string } }).error?.code, 'grant.denied');
  assert.equal(await perms(page), 'declined');
  assert.equal(((await press(page)) as { error?: { code: string } }).error?.code, 'grant.denied');
  assert.equal(page.open('approve').length, 0, 'a decline that stands is not asked again');
  page.close();
  await first.close();
  const next = await runApp({ definition: path, data });
  t.after(() => next.close());
  const page2 = await approvedPage(next);
  t.after(() => page2.close());
  assert.equal(((await press(page2)) as { error?: { code: string } }).error?.code, 'grant.denied');
  assert.equal(page2.open('approve').length, 0);
  assert.equal(await perms(page2), 'declined');
});

test('approval: with no page within the time allowed nothing is decided and the app stays closed', async (t) => {
  const { running, lines } = await start(t, { timeouts: { approvalMs: 300 } }, requiredNotify());
  const ready = await running.ready;
  assert.equal(ready.ok, false);
  assert.ok(lines.some((l) => l.includes('not answered in time')));
  // Unanswered is not declined: the next page asks again.
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], { tellMe: {} }), 204);
  await page.ready();
});

/** The counter with a button whose action sends a notification, which the optional `tellMe` covers. */
function tellDefinition(): Record<string, unknown> {
  const definition = counterDefinition();
  (definition['actions'] as Record<string, unknown>)['tell'] = { description: 'Tell me.', steps: [{ call: 'notify.send', with: { title: 'Count', body: 'Counted.' } }] };
  const home = (definition['surfaces'] as { visual: { views: { home: { body: { children: unknown[] } } } } }).visual.views.home;
  home.body.children.push({ control: 'core:button', id: 'tell', props: { label: 'Tell' }, on: { press: { run: 'tell' } } });
  return definition;
}

test('an optional permission is asked when the person first needs it, at the moment of the call', async (t) => {
  const { running } = await start(t, {}, tellDefinition());
  const page = await approvedPage(running);
  t.after(() => page.close());
  assert.equal(page.open('approve').length, 0, 'nothing is asked as the app opens');
  const pressed = page.session!.event(byId(page.tree(), 'tell').key, 'press', {});
  const req = await page.nextRequest('approve');
  assert.equal(req['moment'], 'call');
  assert.deepEqual((req['requests'] as { key: string }[]).map((r) => r.key), ['tellMe']);
  assert.equal(await page.answer(req['id'], { tellMe: {} }), 204);
  assert.deepEqual(await pressed, { ok: true });
});

test('a second run asks for nothing new and finds the state kept', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, requiredNotify());
  const data = join(dir, 'data');
  const first = await runApp({ definition: path, data });
  const page = await HeadlessPage.open(first.url);
  const req = await page.nextRequest('approve');
  await page.answer(req['id'], { tellMe: {} });
  await page.ready();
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

test('App info is read through the person\'s own session, and the developer parts only when offered', async (t) => {
  const { running } = await start(t, {}, requiredNotify());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  await page.answer(req['id'], { tellMe: {} });
  await page.ready();
  const explanation = (await page.info('explanation')).value as { sections?: unknown[] };
  assert.ok(Array.isArray(explanation.sections));
  const permissions = (await page.info('permissions')).value as { key: string; status: string; answerable: boolean; allowedBy: unknown; allowedAt: unknown }[];
  const tellMe = permissions.find((p) => p.key === 'tellMe')!;
  assert.equal(tellMe.status, 'held');
  assert.equal(tellMe.answerable, true);
  assert.deepEqual(tellMe.allowedBy, { name: 'You', you: true }, 'who allowed it, as the session says');
  assert.equal(typeof tellMe.allowedAt, 'string');
  const people = (await page.info('people')).value as { people: { id: string; owner: boolean }[] };
  assert.deepEqual(people.people.map((p) => [p.id, p.owner]), [['local-user', true]]);
  const activity = (await page.info('activity')).value as { records: { kind: string }[]; next: string | null };
  assert.ok(activity.records.some((r) => r.kind === 'grant.issue'));
  assert.equal((await page.info('activity', { after: 'not a cursor' })).status, 200);
  assert.equal(((await page.info('activity', { after: 'not a cursor' })).value as { error?: unknown }).error !== undefined, true);
  assert.equal((await page.info('activity', { after: 7 })).status, 400);
  assert.equal((await page.info('report')).status, 400, 'the report is a developer part');
  assert.equal((await page.info('records')).status, 400);
  assert.equal((await page.info('nothing')).status, 400);
  // Turning a permission off and on again is the person's own request, which the runtime checks.
  assert.deepEqual((await page.info('setPermission', { key: 'tellMe', on: false })).value, { ok: true });
  const off = (await page.info('permissions')).value as { key: string; status: string }[];
  assert.equal(off.find((p) => p.key === 'tellMe')?.status, 'declined');
  assert.deepEqual((await page.info('setPermission', { key: 'tellMe', on: true })).value, { ok: true });
  assert.equal((await page.info('setPermission', { key: 'tellMe', on: 'yes' })).status, 400);
});

test('the developer option offers the report and the log as the person reads it', async (t) => {
  const { running } = await start(t, { developer: true });
  const page = await approvedPage(running);
  t.after(() => page.close());
  const report = (await page.info('report')).value as { ok: boolean; items: unknown[] };
  assert.equal(report.ok, true);
  const records = (await page.info('records')).value as { kind: string }[];
  assert.ok(records.some((r) => r.kind === 'lifecycle'));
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
  const activity = (await page.info('activity')).value as { records: { kind: string; at: string }[] };
  assert.ok(activity.records.length > 0 && activity.records.every((r) => r.at.startsWith('2030-01-02T03:0')));
  await assert.rejects(
    start(t, { clock: { now: () => '2030-01-01T00:00:00Z' } as never }),
    (e: Error & { code?: string }) => e.code === 'host.options',
  );
});

test('close stops the server, tells the pages, ends their streams and resolves closed', async (t) => {
  const { running } = await start(t);
  const page = await approvedPage(running);
  await running.close();
  await running.closed;
  await page.waitFor(() => page.ended, 5000, 'the stream to end');
  assert.ok(page.host.some((m) => m.type === 'status' && m['state'] === 'closed'));
  await assert.rejects(raw(page.port, { path: page.url.pathname }));
});

test('configuration the definition leaves out comes from the caller, is checked by the runtime and reported as supplied by the host', async (t) => {
  const definition = counterDefinition();
  (definition['capabilities'] as Record<string, unknown>)['web'] = { contract: 'core:http', description: 'A weather service.', required: false };
  (definition['grants'] as Record<string, unknown>)['weather'] = { capability: 'web', scopes: ['http.read'], reason: 'Reads the weather.', required: false };
  const { running } = await start(t, { developer: true, config: { 'web.origin': 'https://api.example.com' } }, definition);
  const page = await approvedPage(running);
  t.after(() => page.close());
  const items = ((await page.info('report')).value as { items: { kind: string; name: string; status: string; detail?: { supplied?: Record<string, unknown> } }[] }).items;
  const web = items.find((i) => i.kind === 'capability' && i.name === 'web');
  assert.equal(web?.status, 'satisfied');
  assert.deepEqual(web?.detail?.supplied, { origin: 'https://api.example.com' });
  const without = await start(t, { developer: true }, definition);
  const other = await approvedPage(without.running);
  t.after(() => other.close());
  const missing = ((await other.info('report')).value as { items: { kind: string; name: string; status: string }[] }).items.find((i) => i.kind === 'capability' && i.name === 'web');
  assert.equal(missing?.status, 'missing', 'nothing is guessed');
  await assert.rejects(start(t, { config: { 'not a key': 1 } }), (e: Error & { code?: string }) => e.code === 'host.options');
  await assert.rejects(start(t, { config: { web: 'x' } }), /alias\.field/);
});

test('the log says which lines are where pages and the agent are served and that the app runs with no page open, and the app is named as given', async (t) => {
  const definition = counterDefinition({ meta: { name: 'Counter \u001b[31mred', description: 'Counts presses.' } });
  (definition['capabilities'] as Record<string, unknown>)['clock'] = { contract: 'core:scheduler', description: 'Wakes the app at a time.' };
  (definition['grants'] as Record<string, unknown>)['wakeMe'] = { capability: 'clock', scopes: ['scheduler.background'], reason: 'Counts while the app is closed.' };
  const dir = tempDir(t);
  const path = writeApp(dir, definition);
  const data = join(dir, 'data');
  const seen: [string, string | undefined][] = [];
  const log = (line: string, kind?: string): void => {
    seen.push([line, kind]);
  };
  const first = await runApp({ definition: path, data, log, agent: true, people: [{ id: 'ana', name: 'Ana', devices: ['laptop', 'phone'] }] });
  assert.equal(first.name, 'Counter \u001b[31mred', 'as the definition gives it; the caller cleans it');
  const page = await HeadlessPage.open(first.url);
  const req = await page.nextRequest('approve');
  const answer: Record<string, unknown> = {};
  for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
  await page.answer(req['id'], answer);
  await page.ready();
  page.close();
  await first.close();
  const second = await runApp({ definition: path, data, log, agent: true, people: [{ id: 'ana', name: 'Ana', devices: ['laptop', 'phone'] }] });
  t.after(() => second.close());
  assert.deepEqual(await second.ready, { ok: true });
  const kinds = (kind: string): string[] => seen.filter(([, k]) => k === kind).map(([l]) => l);
  assert.equal(kinds('listening').length, 4, 'two devices, two runs');
  assert.ok(kinds('listening').every((l) => l.startsWith('listening for Ana (owner) on ')));
  assert.equal(kinds('agent').length, 2);
  assert.ok(kinds('agent').every((l) => l.startsWith('serving an agent for Ana at ')));
  assert.deepEqual(kinds('unattended'), ['the app is running with no page open: it holds permission to run in the background']);
  const kinded = new Set([...kinds('listening'), ...kinds('agent'), ...kinds('unattended')]);
  assert.ok(seen.every(([l, k]) => k !== undefined || !kinded.has(l)));
  assert.ok(seen.filter(([, k]) => k === undefined).length > 0, 'every other line has no kind');
  assert.deepEqual(new Set(seen.map(([, k]) => k)), new Set([undefined, 'listening', 'agent', 'unattended']));
});

test('the log says that the review was not answered when the host stops before the owner answers', async (t) => {
  const { running, lines } = await start(t, {}, requiredNotify());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  await page.nextRequest('approve');
  await running.close();
  assert.ok(lines.includes('the permission review was not answered by You, so nothing was decided'));
  assert.ok(!lines.some((l) => l.includes('0 given, 0 declined')));
});
