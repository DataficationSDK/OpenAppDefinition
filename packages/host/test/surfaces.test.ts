import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ManualClock } from '@openappdefinition/runtime';
import { HostError, approveInTerminal, openAppData, runApp, serveAgentStdio } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { CORE, HeadlessPage, nodes, tempDir, writeApp } from './helpers.ts';

/**
 * An app that counts how often it was opened and closed, the minutes it was
 * open, and the ticket changes it heard, and shows them with `env.online`
 * and whether it has a location.
 */
function watched(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.watched',
    version: '1.0.0',
    meta: { name: 'Watched', description: 'Counts what happens to it.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      tickets: { contract: 'core:records', description: 'Tickets.', config: { collection: 'tickets' } },
      location: { contract: 'core:location', description: 'Where you are.', required: false },
    },
    grants: {
      readTickets: { capability: 'tickets', scopes: ['records.read'], reason: 'Lists tickets.' },
      where: { capability: 'location', scopes: ['location.current'], reason: 'Finds you.', required: false },
    },
    state: {
      opens: { type: 'integer', initial: 0, description: 'Times opened.' },
      closes: { type: 'integer', initial: 0, description: 'Times closed.' },
      ticks: { type: 'integer', initial: 0, description: 'Minutes open.' },
      changes: { type: 'integer', initial: 0, description: 'Ticket changes heard.' },
      last: { type: 'string', initial: '', description: 'What the last listing said.' },
    },
    actions: {
      list: {
        description: 'Lists the tickets.',
        steps: [{ call: 'tickets.list', with: {}, as: 'page', onError: [{ set: 'state.last', to: '=error.message' }, { return: '=error.message' }] }, { set: 'state.last', to: '=`${size(page.items)} tickets`' }, { return: '=state.last' }],
        output: 'string',
      },
    },
    rules: {
      opened: { description: 'Counts opens.', when: { lifecycle: 'open' }, do: [{ set: 'state.opens', to: '=state.opens + 1' }] },
      closed: { description: 'Counts closes.', when: { lifecycle: 'close' }, do: [{ set: 'state.closes', to: '=state.closes + 1' }] },
      tick: { description: 'Counts minutes open.', when: { every: 'PT1M' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] },
      heard: { description: 'Counts ticket changes.', when: { event: 'tickets.changed' }, do: [{ set: 'state.changes', to: '=state.changes + 1' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Watched',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'line', props: { value: '=`opens ${state.opens} closes ${state.closes} ticks ${state.ticks} changes ${state.changes} online ${env.online} location ${capabilities.location.available}`' } },
                { control: 'core:text', id: 'last', props: { value: '=state.last' } },
                { control: 'core:button', id: 'list', props: { label: 'List' }, on: { press: { run: 'list' } } },
              ],
            },
          },
        },
      },
      agent: { instructions: 'Lists tickets.' },
    },
    ...extra,
  };
}

const SAMPLE = { tickets: { list: { items: [{ id: 'T-1' }, { id: 'T-2' }] } } };

async function start(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> = {}, definition = watched()): Promise<{ running: RunningApp; lines: string[]; clock: ManualClock; data: string; path: string }> {
  const dir = tempDir(t);
  const path = writeApp(dir, definition, 'watched', SAMPLE);
  const lines: string[] = [];
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const data = join(dir, 'data');
  const running = await runApp({ definition: path, data, clock, log: (l) => lines.push(l), timeouts: { pageGraceMs: 0 }, ...options });
  t.after(() => running.close());
  return { running, lines, clock, data, path };
}

/** Opens a page and approves what the app asks for, if it asks. */
async function page(running: RunningApp): Promise<HeadlessPage> {
  const p = await HeadlessPage.open(running.url);
  await p.waitFor(() => p.status?.['state'] === 'ready' || p.open('approve').length > 0, 10_000, 'the review or the app');
  const req = p.open('approve')[0];
  if (req !== undefined) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { name: string; part: string[] }[]) answer[[...r.part, r.name].join('.')] = {};
    assert.equal(await p.answer(req['id'], answer), 204);
  }
  await p.ready();
  return p;
}

function line(p: HeadlessPage): string {
  return String(nodes(p.tree()).find((n) => n.id === 'line')?.props['value'] ?? '');
}

async function lineIs(p: HeadlessPage, expected: RegExp): Promise<void> {
  await p.treeWhere((tree) => expected.test(String(nodes(tree).find((n) => n.id === 'line')?.props['value'] ?? '')), 5000).catch(() => {
    throw new Error(`the page shows "${line(p)}", not ${expected}`);
  });
}

interface Seen {
  kind: string;
  outcome?: string;
  error?: { code: string };
  data: { event?: string; rule?: string } | null;
}

/** The whole log as the owner's page reads it (newest first, a page at a time), put oldest first. */
async function activity(p: HeadlessPage): Promise<Seen[]> {
  const out: Seen[] = [];
  let after: string | undefined;
  for (let i = 0; i < 50; i++) {
    const page = (await p.info('activity', after === undefined ? {} : { after })).value as { records: Seen[]; next: string | null };
    out.push(...page.records);
    if (page.next === null || page.records.length === 0) break;
    after = page.next;
  }
  return out.reverse();
}

/** The visual surface opening and closing, as the log has them, through a page that reads it. */
async function lifecycle(p: HeadlessPage): Promise<string[]> {
  return (await activity(p)).filter((x) => x.kind === 'lifecycle' && (x.data?.event === 'open' || x.data?.event === 'close')).map((x) => x.data!.event!);
}

/** The resolution report as it stands, read through a page with the developer option. */
async function report(p: HeadlessPage): Promise<{ kind: string; name: string; status: string; note?: string }[]> {
  return ((await p.info('report')).value as { items: { kind: string; name: string; status: string; note?: string }[] }).items;
}

async function settle(ms = 50): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

test('the app is open while a page is: opened when the first connects, closed when the last goes; a timed rule stops meanwhile and fires once on return', async (t) => {
  const { running, lines, clock } = await start(t);
  const first = await page(running);
  // The open rule ran before the first tree was sent.
  assert.match(line(first), /^opens 1 closes 0 ticks 0 /);
  assert.deepEqual(await running.ready, { ok: true });
  clock.advance(60_000);
  await lineIs(first, /ticks 1 /);
  const second = await HeadlessPage.open(running.url);
  await second.ready();
  first.close();
  await settle();
  assert.deepEqual(await lifecycle(second), ['open'], 'one page still open: the app stays open');
  second.close();
  await settle();
  clock.advance(10 * 60_000);
  await settle();
  const back = await HeadlessPage.open(running.url);
  t.after(() => back.close());
  await back.ready();
  // Ten minutes passed with no page open. The rule did not run once a minute meanwhile: it fell due, and fires once as the app opens again.
  await lineIs(back, /^opens 2 closes 1 ticks 2 /);
  clock.advance(60_000);
  await lineIs(back, /^opens 2 closes 1 ticks 3 /);
  assert.deepEqual(await lifecycle(back), ['open', 'close', 'open']);
  assert.ok(lines.includes('a page connected for You (1 open)'));
  assert.ok(lines.includes('a page disconnected for You (0 open)'));
  assert.ok(lines.some((l) => l.startsWith('no page is open for You on browser')));
});

test('a page reloaded within the grace period does not close and open the app', async (t) => {
  const { running } = await start(t, { timeouts: { pageGraceMs: 2000 } });
  const first = await page(running);
  first.close();
  await settle();
  const again = await HeadlessPage.open(running.url);
  t.after(() => again.close());
  await again.ready();
  await lineIs(again, /^opens 1 closes 0 /);
  assert.deepEqual(await lifecycle(again), ['open']);
});

test('with no page the app loads and never opens on the page, so timed rules stay still', async (t) => {
  const first = await start(t);
  await page(first.running);
  await first.running.close();
  // The same instance again, with every permission given earlier and nobody at a page.
  const lines: string[] = [];
  const clock = new ManualClock('2026-11-13T10:00:00Z');
  const running = await runApp({ definition: first.path, data: first.data, clock, log: (l) => lines.push(l), timeouts: { pageGraceMs: 0 } });
  t.after(() => running.close());
  const ready = await running.ready;
  assert.equal(ready.ok, true, ready.ok ? '' : ready.error.message);
  clock.advance(5 * 60_000);
  await settle();
  await running.close();
  const store = await openAppData(first.data, 'com.example.watched');
  try {
    const events = store.audit.query({ kind: 'lifecycle' }).map((r) => (r.data as { event?: string }).event).filter((e) => e === 'open' || e === 'close');
    assert.deepEqual(events, ['open', 'close'], 'only those of the first run, which had a page');
    assert.equal(store.audit.query({ kind: 'rule' }).filter((r) => (r.data as { rule?: string }).rule === 'tick').length, 0);
  } finally {
    await store.close();
  }
});

test('closing the host runs close once, whether a page is open or already gone', async (t) => {
  const a = await start(t);
  await page(a.running);
  await a.running.close();
  const b = await start(t);
  const p = await page(b.running);
  p.close();
  await settle();
  await b.running.close();
  for (const run of [a, b]) {
    const store = await openAppData(run.data, 'com.example.watched');
    try {
      const closes = store.audit.query({ kind: 'lifecycle' }).filter((r) => (r.data as { event?: string }).event === 'close');
      assert.equal(closes.length, 1);
    } finally {
      await store.close();
    }
  }
});

test('an agent connected with no page open does not keep timed rules running', async (t) => {
  const { running, clock } = await start(t, { agent: true });
  const p = await page(running);
  p.close();
  await settle();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  clock.advance(5 * 60_000);
  await settle();
  const uri = (await client.listResources()).resources.find((r) => r.name === 'ticks')!.uri;
  const read = await client.readResource({ uri });
  assert.equal(JSON.parse((read.contents[0] as { text: string }).text), 0);
});

test('the resolution report names the surfaces the host serves: visual from the page, agent only when offered, never voice', async (t) => {
  const voice = { surfaces: { ...(watched()['surfaces'] as object), voice: { intents: { list: { examples: ['list the tickets'], action: 'list' } } } } };
  const surfaces = async (running: RunningApp): Promise<Record<string, string>> => {
    const p = await page(running);
    t.after(() => p.close());
    return Object.fromEntries((await report(p)).filter((i) => i.kind === 'surface').map((i) => [i.name, i.status]));
  };
  const plain = await start(t, { developer: true }, watched(voice));
  assert.deepEqual(await surfaces(plain.running), { visual: 'satisfied', agent: 'missing', voice: 'missing' });
  const withAgent = await start(t, { agent: true, developer: true }, watched(voice));
  assert.deepEqual(await surfaces(withAgent.running), { visual: 'satisfied', agent: 'satisfied', voice: 'missing' });
});

test('offline: services fail as unreachable, the page sees env.online, and going back online works again', async (t) => {
  const { running, lines } = await start(t, { online: false });
  const p = await page(running);
  await lineIs(p, /online false /);
  assert.ok(lines.includes('the host starts offline: services cannot be reached'));
  await p.session!.event(nodes(p.tree()).find((n) => n.id === 'list')!.key, 'press', {});
  await p.treeWhere((tree) => /could not be reached/.test(String(nodes(tree).find((n) => n.id === 'last')?.props['value'])));
  running.setOnline(true);
  await lineIs(p, /online true /);
  await p.session!.event(nodes(p.tree()).find((n) => n.id === 'list')!.key, 'press', {});
  await p.treeWhere((tree) => nodes(tree).find((n) => n.id === 'last')?.props['value'] === '2 tickets');
  running.setOnline(false);
  await lineIs(p, /online false /);
  assert.ok(lines.includes('the host is offline: services cannot be reached'));
  assert.throws(() => running.setOnline('no' as never), HostError);
  await assert.rejects(runApp({ definition: '/nowhere.oad.json', online: 'yes' as never }), /online must be true or false/);
});

test('an event delivered by hand goes through the grant check, and an answer replaced holds from then on', async (t) => {
  const { running } = await start(t);
  const p = await page(running);
  assert.equal(running.deliver('tickets', 'changed', { id: 'T-1', change: 'deleted' }), 1);
  await lineIs(p, /changes 1 /);
  assert.throws(() => running.deliver('tickets', 'exploded', {}), (e: unknown) => e instanceof HostError && e.code === 'host.options' && /no event/.test(e.message));
  assert.throws(() => running.deliver('camera', 'changed', {}), HostError);
  // A payload that does not fit the contract is refused by the runtime, as from any provider.
  assert.equal(running.deliver('tickets', 'changed', { id: 7 }), 1);
  await settle();
  const press = async (): Promise<void> => {
    await p.session!.event(nodes(p.tree()).find((n) => n.id === 'list')!.key, 'press', {});
  };
  running.answer('tickets', 'list', { value: { items: [] } });
  await press();
  await p.treeWhere((tree) => nodes(tree).find((n) => n.id === 'last')?.props['value'] === '0 tickets');
  running.answer('tickets', 'list', { error: 'the help desk is down' });
  await press();
  await p.treeWhere((tree) => /the help desk is down/.test(String(nodes(tree).find((n) => n.id === 'last')?.props['value'])));
  running.answer('tickets', 'list', undefined);
  await press();
  await p.treeWhere((tree) => nodes(tree).find((n) => n.id === 'last')?.props['value'] === '2 tickets');
  assert.throws(() => running.answer('tickets', 'explode', { value: 1 }), HostError);
  assert.equal(await lineIs(p, /changes 1 /), undefined, 'the payload that did not fit was not delivered');
});

test('an event is not delivered without a grant that covers it', async (t) => {
  const definition = watched();
  const grants = definition['grants'] as Record<string, unknown>;
  grants['readTickets'] = { ...(grants['readTickets'] as object), required: false };
  const { running } = await start(t, {}, definition);
  const p = await HeadlessPage.open(running.url);
  t.after(() => p.close());
  await p.ready();
  // Its tickets are sample data, so the grant was given without asking; turned off, nothing covers the event.
  assert.deepEqual((await p.info('setPermission', { key: 'readTickets', on: false })).value, { ok: true });
  assert.equal(running.deliver('tickets', 'changed', { id: 'T-1', change: 'deleted' }), 1, 'the subscription heard it');
  await settle();
  await lineIs(p, /changes 0 /);
  const records = await activity(p);
  assert.ok(records.some((r) => (r.kind === 'operation' || r.kind === 'event') && r.outcome === 'error' && r.error?.code.startsWith('grant.') === true), 'the refusal is recorded');
});

test('a capability left unbound is unavailable, a required one fails the load, and an unknown name is refused', async (t) => {
  const { running, lines } = await start(t, { without: ['location'], developer: true });
  const p = await page(running);
  await lineIs(p, /location false$/);
  assert.ok(lines.includes('left unbound: location'));
  const item = (await report(p)).find((i) => i.kind === 'capability' && i.name === 'location')!;
  assert.equal(item.status, 'missing');
  assert.match(item.note ?? '', /started without it/);

  const required = await start(t, { without: ['tickets'], timeouts: { approvalMs: 100, pageGraceMs: 0 } });
  const ready = await required.running.ready;
  assert.equal(ready.ok, false);
  assert.match(ready.ok ? '' : ready.error.message, /tickets/);

  const dir = tempDir(t);
  const path = writeApp(dir, watched(), 'watched', SAMPLE);
  await assert.rejects(runApp({ definition: path, data: join(dir, 'data'), without: ['camera'] }), (e: unknown) => e instanceof HostError && e.code === 'host.options' && /camera/.test(e.message) && /tickets, location/.test(e.message));
  await assert.rejects(runApp({ definition: path, data: join(dir, 'data'), without: ['../x'] }), /without must be a list/);
  // The terminal review and an agent alone take it too.
  const out = new PassThrough();
  const result = await approveInTerminal({ definition: path, data: join(dir, 'data'), approveAll: true, without: ['location'], output: out });
  assert.deepEqual(result.missing.includes('where') || !result.granted.includes('where'), true, 'nothing is asked for a capability left unbound');
  await assert.rejects(serveAgentStdio({ definition: path, data: join(dir, 'data'), approveAll: true, without: ['tickets'], stdin: new PassThrough(), stdout: new PassThrough() }), /tickets/);
});
