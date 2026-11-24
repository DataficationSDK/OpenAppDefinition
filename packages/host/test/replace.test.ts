/**
 * An app started in place of a running one (`replaces`): the same listener,
 * the same addresses and agent token, the new version served there, and
 * every refusal made before the running app is touched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HostError, runApp } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { inPlaceHooks } from '../src/run.ts';
import { HeadlessPage, StandInPage, counterDefinition, countText, eventually, logger, openAllowing, raw, shape, tempDir, writeApp } from './helpers.ts';
import type { RawResponse } from './helpers.ts';

type T = Parameters<typeof tempDir>[0];

/** Saves a definition the way an editor does: a new file renamed over the old one. */
function rewrite(path: string, definition: unknown): void {
  writeFileSync(`${path}.new`, JSON.stringify(definition, null, 2));
  renameSync(`${path}.new`, path);
}

/** The counter, with the text of its count worded otherwise, so a test can tell the versions apart in the tree. */
function totalDefinition(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return JSON.parse(JSON.stringify(counterDefinition(extra)).replace('`Count ${state.count}`', '`Total ${state.count}`')) as Record<string, unknown>;
}

async function started(t: T, extra: Partial<RunOptions> = {}, definition: unknown = counterDefinition()): Promise<{ dir: string; path: string; options: RunOptions; running: RunningApp; lines: string[] }> {
  const dir = tempDir(t);
  const path = writeApp(dir, definition);
  const { lines, log } = logger();
  const options: RunOptions = { definition: path, data: join(dir, 'data'), log, timeouts: { approvalMs: 10_000 }, ...extra };
  const running = await runApp(options);
  t.after(() => running.close());
  t.after(() => {
    inPlaceHooks.gap = undefined;
    inPlaceHooks.closing = undefined;
  });
  return { dir, path, options, running, lines };
}

async function replace(t: T, options: RunOptions): Promise<RunningApp> {
  const next = await runApp(options);
  t.after(() => next.close());
  return next;
}

/** The page at an address: its status, its title and its data block. */
async function pageAt(url: string): Promise<{ status: number; title: string | undefined; data: Record<string, unknown> | undefined }> {
  const u = new URL(url);
  const r = await raw(Number(u.port), { path: u.pathname });
  const title = /<title>([^<]*)<\/title>/.exec(r.body)?.[1];
  const block = /<script type="application\/json" id="oad-app">([^<]*)<\/script>/.exec(r.body)?.[1];
  return { status: r.status, title, data: block === undefined ? undefined : (JSON.parse(block) as Record<string, unknown>) };
}

/** Tries to bind a port on the loopback address: `'bound'` (and released at once) or the error's code. */
function bindPort(port: number): Promise<string> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (e) => resolve((e as NodeJS.ErrnoException).code ?? 'error'));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve('bound')));
  });
}

/** A request's outcome, or the code of the error that stopped it (a refused connection, say). */
async function attempt(port: number, path: string): Promise<RawResponse | string> {
  try {
    return await raw(port, { path });
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? 'error';
  }
}

function portOf(running: RunningApp): number {
  return Number(new URL(running.url).port);
}

function urlsOf(running: RunningApp): string[] {
  return running.people.flatMap((p) => Object.values(p.urls));
}

async function agentClient(t: T, url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));
  return client;
}

test('an app started in place of a running one keeps every address and the agent token, and serves the new version there', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin', devices: ['laptop', 'phone'] }];
  const s = await started(t, { people, agent: { for: 'fin' } });
  const owner = await openAllowing(s.running.url);
  t.after(() => owner.close());
  for (const url of urlsOf(s.running)) {
    const before = await pageAt(url);
    assert.equal(before.title, 'Counter');
    assert.equal(before.data?.['run'], 1);
  }
  assert.equal(s.running.id, 'com.example.hostcounter');
  assert.equal(s.running.version, '1.0.0');

  rewrite(s.path, counterDefinition({ version: '1.1.0', meta: { name: 'Counter Two', description: 'Counts presses.' } }));
  const next = await replace(t, { ...s.options, replaces: s.running });
  await s.running.closed;
  assert.equal(next.url, s.running.url);
  assert.deepEqual(next.people, s.running.people, 'every person keeps the address of each device');
  assert.deepEqual(next.agent, s.running.agent, 'the same agent acting for the same person keeps its bearer token');
  assert.equal(next.version, '1.1.0');
  assert.equal(next.id, s.running.id);
  assert.equal(next.name, 'Counter Two');
  for (const url of urlsOf(next)) {
    const after = await pageAt(url);
    assert.equal(after.status, 200);
    assert.equal(after.title, 'Counter Two', 'the page served at the same address is the new version');
    assert.equal(after.data?.['run'], 2, 'the run number differs from the one before on this listener');
  }
  const tokens = [...urlsOf(next).map((u) => new URL(u).pathname.split('/')[1]!), next.agent!.token];
  assert.ok(s.lines.every((l) => tokens.every((tok) => !l.includes(tok))), 'no token reaches the log');
  assert.ok(s.lines.includes('stopped, for the app to start again in its place'));
});

test('the listener is never released: during the gap a bind of its port fails, and every request gets 503 at once with nothing read', async (t) => {
  const s = await started(t, { agent: true });
  const port = portOf(s.running);
  const path = new URL(s.running.url).pathname;
  let bound: string | undefined;
  let answers: RawResponse[] = [];
  let oldClosed = false;
  void s.running.closed.then(() => (oldClosed = true));
  inPlaceHooks.gap = async () => {
    bound = await bindPort(port);
    answers = await Promise.all([
      raw(port, { path }),
      raw(port, { path: `${path}events` }),
      raw(port, { path: '/' }),
      raw(port, { path: '/not-a-token/app.js', headers: { host: 'evil.example' } }),
      // A body far shorter than its length: the answer comes without waiting for the rest, so none of it was read.
      raw(port, { method: 'POST', path: `${path}answer`, headers: { 'content-type': 'application/json', 'content-length': '200000' }, body: '{' }),
      raw(port, { method: 'POST', path: '/mcp', headers: { authorization: `Bearer ${s.running.agent!.token}`, 'content-type': 'application/json' }, body: '{}' }),
    ]);
  };
  const next = await replace(t, { ...s.options, replaces: s.running });
  assert.ok(oldClosed, 'the old app had stopped serving when the gap was reached');
  assert.equal(bound, 'EADDRINUSE', 'nothing else can bind the port in the gap');
  assert.equal(answers.length, 6);
  for (const a of answers) {
    assert.equal(a.status, 503);
    assert.equal(a.headers['retry-after'], '1');
    assert.equal(a.headers['connection'], 'close');
    assert.equal(a.body, 'The app is being updated. Reload this page in a moment. If it then shows an error, close this tab and open the app again from where you started it.\n');
    assert.equal(a.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(a.headers['refresh'], undefined, 'nothing in the gap\'s answer makes a browser load anything by itself');
    assert.equal(a.headers['location'], undefined);
    assert.equal(a.headers['oad-mark'], undefined, 'the gap\'s answer carries no mark');
    assert.equal(a.headers['oad-run'], undefined);
    assert.deepEqual(shape(a), shape(answers[0]!), 'one answer at every path, whatever the request carries');
  }
  assert.equal((await pageAt(next.url)).status, 200, 'the new app serves once the gap is over');
});

test('each refusal comes before the running app is touched: it goes on serving its version at its addresses', async (t) => {
  const roles = { editor: { description: 'Edits.' } };
  const people = [{ id: 'owner', name: 'Owner' }, { id: 'bob', name: 'Bob', roles: ['editor'] }];
  const s = await started(t, { people }, counterDefinition({ roles }));
  const page = await openAllowing(s.running.url);
  t.after(() => page.close());
  const elsewhere = tempDir(t);
  const cases: { what: string; code: string; words: RegExp; run: () => Promise<RunningApp> }[] = [
    {
      what: 'a definition that fails its checks',
      code: 'host.definition',
      words: /./,
      run: () => {
        rewrite(s.path, { ...counterDefinition({ roles }), actions: 7 });
        return runApp({ ...s.options, replaces: s.running });
      },
    },
    {
      what: 'another app',
      code: 'host.options',
      words: /describes the app com\.example\.other, not com\.example\.hostcounter/,
      run: () => {
        rewrite(s.path, counterDefinition({ roles, id: 'com.example.other' }));
        return runApp({ ...s.options, replaces: s.running });
      },
    },
    {
      what: 'another data directory',
      code: 'host.options',
      words: /same data directory/,
      run: () => {
        rewrite(s.path, counterDefinition({ roles, version: '1.1.0' }));
        return runApp({ ...s.options, data: join(elsewhere, 'data'), replaces: s.running });
      },
    },
    {
      what: 'a role a person holds that the new definition does not declare',
      code: 'host.options',
      words: /Bob is given the role editor, which this app does not declare\. It declares: writer\./,
      run: () => {
        rewrite(s.path, counterDefinition({ version: '1.1.0', roles: { writer: { description: 'Writes.' } } }));
        return runApp({ ...s.options, replaces: s.running });
      },
    },
    {
      what: 'another port',
      code: 'host.options',
      words: /port must be left out or be/,
      run: () => runApp({ ...s.options, port: portOf(s.running) === 65535 ? 65534 : portOf(s.running) + 1, replaces: s.running }),
    },
    {
      what: 'something runApp did not return',
      code: 'host.options',
      words: /an app that runApp started in this process/,
      run: () => runApp({ ...s.options, replaces: { ...s.running } as RunningApp }),
    },
  ];
  for (const c of cases) {
    await assert.rejects(c.run(), (e: unknown) => e instanceof HostError && e.code === c.code && c.words.test(e.message), c.what);
    assert.equal(page.status?.['state'], 'ready', `${c.what}: the page is not told anything`);
    assert.equal(page.ended, false, `${c.what}: the page's stream stays open`);
    const served = await pageAt(s.running.url);
    assert.equal(served.status, 200, c.what);
    assert.equal(served.data?.['run'], 1, `${c.what}: the running app still serves its own version`);
  }
  assert.ok(!page.host.some((m) => m['state'] === 'closed'));
  // Nothing was claimed by the refusals: a good start in its place goes ahead.
  rewrite(s.path, counterDefinition({ roles, version: '1.2.0' }));
  const next = await replace(t, { ...s.options, replaces: s.running });
  assert.equal(next.version, '1.2.0');
  // The app it replaced no longer serves, so nothing starts in its place again.
  await assert.rejects(runApp({ ...s.options, replaces: s.running }), (e: unknown) => e instanceof HostError && e.code === 'host.options' && /stopped serving/.test(e.message));
});

test('a person dismissed during the run is not admitted by an app started in its place, nor their agent, and their old address answers as nobody\'s', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin' }];
  const s = await started(t, { people, agent: { for: 'fin' } });
  const owner = await openAllowing(s.running.url);
  t.after(() => owner.close());
  const finUrl = s.running.people.find((p) => p.id === 'fin')!.urls['browser']!;
  s.running.dismiss('fin');
  const next = await replace(t, { ...s.options, replaces: s.running });
  assert.deepEqual(
    next.people.map((p) => p.id),
    ['maria'],
  );
  assert.equal(next.url, s.running.url);
  assert.equal(next.agent, undefined);
  assert.equal(s.lines.filter((l) => l.startsWith('Fin is not given access by this start')).length, 1, 'one log line names them');
  assert.ok(s.lines.includes('no agent is served for Fin: their access ended while the app ran'));
  const port = portOf(next);
  const nobody = await raw(port, { path: '/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/' });
  assert.equal(nobody.status, 404);
  assert.deepEqual(shape(await raw(port, { path: new URL(finUrl).pathname })), shape(nobody));
  assert.deepEqual(shape(await raw(port, { path: '/mcp', method: 'POST', headers: { authorization: `Bearer ${s.running.agent!.token}`, 'content-type': 'application/json' }, body: '{}' })), shape(nobody));
});

test('a person dismissed while the old app closes in place has no seat in the app started in its place, and their old address answers as nobody\'s', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin' }];
  const s = await started(t, { people, agent: { for: 'fin' } });
  const owner = await openAllowing(s.running.url);
  t.after(() => owner.close());
  const finUrl = s.running.people.find((p) => p.id === 'fin')!.urls['browser']!;
  const fin = await openAllowing(finUrl);
  t.after(() => fin.close());
  let dismissed = false;
  // While the old app closes in place: its sessions have closed, its work and its data not yet.
  inPlaceHooks.closing = () => {
    s.running.dismiss('fin');
    dismissed = true;
  };
  const next = await replace(t, { ...s.options, replaces: s.running });
  assert.ok(dismissed);
  assert.ok(s.lines.includes("Fin's access was taken away while the app runs"), 'the dismissal took effect in the old app');
  assert.deepEqual(
    next.people.map((p) => p.id),
    ['maria'],
    'the dismissal holds in the app started in its place',
  );
  assert.equal(next.agent, undefined, 'nor is their agent served');
  assert.equal(s.lines.filter((l) => l.startsWith('Fin is not given access by this start')).length, 1);
  const port = portOf(next);
  const nobody = await raw(port, { path: '/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/' });
  assert.equal(nobody.status, 404);
  assert.deepEqual(shape(await raw(port, { path: new URL(finUrl).pathname })), shape(nobody));
  assert.deepEqual(shape(await raw(port, { path: `${new URL(finUrl).pathname}events` })), shape(nobody));
});

test('a close in place that fails is a failure after the close: the error is thrown, the data is released and nothing is left listening', async (t) => {
  const s = await started(t, { agent: true });
  const page = await openAllowing(s.running.url);
  t.after(() => page.close());
  const port = portOf(s.running);
  const failure = new Error('the disk failed while the app closed');
  inPlaceHooks.closing = () => {
    throw failure;
  };
  await assert.rejects(runApp({ ...s.options, replaces: s.running }), (e: unknown) => e === failure);
  await s.running.closed;
  assert.equal(await attempt(port, new URL(s.running.url).pathname), 'ECONNREFUSED', 'nothing answers at the port');
  assert.equal(await bindPort(port), 'bound', 'the port is free');
  await s.running.close();
  // The data directory was released: a new start can take it.
  inPlaceHooks.closing = undefined;
  const again = await runApp({ ...s.options });
  t.after(() => again.close());
  assert.equal((await pageAt(again.url)).status, 200);
});

test('an app that cannot start after the one it replaces closed leaves nothing listening', async (t) => {
  const s = await started(t);
  const port = portOf(s.running);
  const lock = join(s.dir, 'data', 'apps', 'com.example.hostcounter', 'lock');
  // The data directory is taken by another live process the moment the old app released it.
  inPlaceHooks.gap = () => writeFileSync(lock, `${process.ppid}\n`);
  t.after(() => rmSync(lock, { force: true }));
  await assert.rejects(runApp({ ...s.options, replaces: s.running }), (e: unknown) => e instanceof HostError && e.code === 'host.data');
  await s.running.closed;
  assert.equal(await attempt(port, new URL(s.running.url).pathname), 'ECONNREFUSED');
  assert.equal(await bindPort(port), 'bound', 'the port is free: the addresses are dead');
});

test('a stop asked while another app starts in its place starts nothing and releases the listener', async (t) => {
  const s = await started(t);
  const port = portOf(s.running);
  inPlaceHooks.gap = () => s.running.close();
  await assert.rejects(runApp({ ...s.options, replaces: s.running }), (e: unknown) => e instanceof HostError && e.code === 'host.options' && /stopped while another was starting/.test(e.message));
  await s.running.closed;
  assert.equal(await attempt(port, '/'), 'ECONNREFUSED');
});

test('an open page is told the app returns and finds the new version at its address; an agent opens a new session with the same token', async (t) => {
  const s = await started(t, { agent: true });
  const page = await openAllowing(s.running.url);
  t.after(() => page.close());
  assert.equal(page.run, 1, 'the first event of the stream carries the run number');
  const client = await agentClient(t, s.running.agent!.url, s.running.agent!.token);
  assert.notEqual((await client.callTool({ name: 'bump', arguments: {} })).isError, true);
  await page.treeWhere((tree) => countText(tree) === 'Count 1');

  rewrite(s.path, totalDefinition({ version: '1.1.0' }));
  const next = await replace(t, { ...s.options, replaces: s.running });
  await page.waitFor(() => page.ended, 10_000, 'the stream to end');
  assert.deepEqual(page.status, { type: 'status', state: 'closed', returning: true });
  await assert.rejects(client.callTool({ name: 'bump', arguments: {} }), 'the old session is gone');

  const again = await openAllowing(next.url);
  t.after(() => again.close());
  assert.equal(again.run, 2);
  assert.equal(countText(again.tree()), 'Total 1', 'the new version, with the state kept');
  const fresh = await agentClient(t, next.agent!.url, s.running.agent!.token);
  assert.notEqual((await fresh.callTool({ name: 'bump', arguments: {} })).isError, true);
  await again.treeWhere((tree) => countText(tree) === 'Total 2');
});

test('two starts asked at once in the place of one app: one goes ahead, the other is refused', async (t) => {
  const s = await started(t);
  rewrite(s.path, counterDefinition({ version: '1.1.0' }));
  const results = await Promise.allSettled([runApp({ ...s.options, replaces: s.running }), runApp({ ...s.options, replaces: s.running })]);
  for (const r of results) if (r.status === 'fulfilled') t.after(() => r.value.close());
  const ok = results.filter((r) => r.status === 'fulfilled');
  const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(refused.length, 1);
  assert.ok(refused[0]!.reason instanceof HostError && refused[0]!.reason.code === 'host.options' && /being started in place of this one already/.test(refused[0]!.reason.message));
  assert.equal((await pageAt(s.running.url)).data?.['run'], 2);
});

test('after a real stop and a new start in the same process, an address of the first run opens nothing', async (t) => {
  const s = await started(t);
  const port = portOf(s.running);
  const old = new URL(s.running.url).pathname;
  await s.running.close();
  const second = await runApp({ ...s.options, port });
  t.after(() => second.close());
  assert.notEqual(second.url, s.running.url);
  const nobody = await raw(port, { path: '/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/' });
  assert.equal(nobody.status, 404);
  assert.deepEqual(shape(await raw(port, { path: old })), shape(nobody));
  assert.equal((await pageAt(second.url)).data?.['run'], 1, 'a new listener counts its runs from 1');
});

test('a page whose stream stays open across a start in place, and connects again to the new run, loads itself again', async (t) => {
  const s = await started(t);
  const owner = await openAllowing(s.running.url);
  t.after(() => owner.close());
  const page = await StandInPage.open(s.running.url);
  t.after(() => page.close());
  // Asleep through the start in place: the page acts on nothing, so it never hears that the app returns.
  page.asleep = true;
  let release!: () => void;
  page.retry = new Promise<void>((r) => (release = r));
  owner.close();
  const next = await replace(t, { ...s.options, replaces: s.running });
  await page.waitFor(() => page.drops === 1, 10_000, 'the stream to drop');
  assert.deepEqual(page.done, [], 'nothing was acted on while asleep');
  page.asleep = false;
  // The browser connects the stream again, and it reaches the app now serving at the same address.
  release();
  await page.waitFor(() => page.done.includes('reload'), 10_000, 'the page to load itself again');
  assert.equal(page.connects, 2);
  assert.deepEqual(page.done, ['closeStream', 'reload']);
  assert.equal((await pageAt(next.url)).data?.['run'], 2);
});

test('the page and the first event of its stream carry the address\'s mark and the run; each address has its own mark, kept with its token by an app started in place', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin', devices: ['laptop', 'phone'] }];
  const s = await started(t, { people });
  const owner = await openAllowing(s.running.url);
  t.after(() => owner.close());
  const marks = async (running: RunningApp, run: number): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    for (const url of urlsOf(running)) {
      const u = new URL(url);
      const r = await raw(Number(u.port), { path: u.pathname });
      assert.equal(r.status, 200);
      const data = (await pageAt(url)).data!;
      const mark = data['mark'] as string;
      assert.equal(typeof mark, 'string');
      assert.equal(r.headers['oad-mark'], mark, 'the page carries the mark of its address in a header');
      assert.equal(r.headers['oad-run'], String(run), 'and the run');
      assert.equal(data['run'], run);
      assert.match(mark, /^[A-Za-z0-9_-]{43}$/, 'a mark holds 256 random bits');
      assert.notEqual(mark, u.pathname.split('/')[1], 'a mark is not the token');
      const stream = await HeadlessPage.open(url);
      assert.equal(stream.mark, mark, 'the first event of the stream carries the mark');
      assert.equal(stream.run, run);
      stream.close();
      out.set(url, mark);
    }
    return out;
  };
  const before = await marks(s.running, 1);
  assert.equal(before.size, 3);
  assert.equal(new Set(before.values()).size, 3, 'every address has a mark of its own');
  const tokens = urlsOf(s.running).map((u) => new URL(u).pathname.split('/')[1]!);
  for (const mark of before.values()) assert.ok(!tokens.includes(mark));
  const next = await replace(t, { ...s.options, replaces: s.running });
  const after = await marks(next, 2);
  assert.deepEqual([...after], [...before], 'each address keeps its mark with its token');
  // A new start in a new listener makes new marks.
  await next.close();
  const fresh = await runApp({ ...s.options });
  t.after(() => fresh.close());
  const anew = await marks(fresh, 1);
  for (const mark of anew.values()) assert.ok(![...before.values()].includes(mark));
});

test('no mark and no token reaches the log, through a start in place, a dismissal and a stop', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin', devices: ['laptop', 'phone'] }];
  const s = await started(t, { people, agent: true, logUrl: false });
  const owner = await openAllowing(s.running.url);
  t.after(() => owner.close());
  const fin = await HeadlessPage.open(s.running.people[1]!.urls['laptop']!);
  t.after(() => fin.close());
  const secrets = new Set<string>([s.running.agent!.token]);
  const collect = async (running: RunningApp): Promise<void> => {
    for (const url of urlsOf(running)) {
      secrets.add(new URL(url).pathname.split('/')[1]!);
      secrets.add((await pageAt(url)).data!['mark'] as string);
    }
  };
  await collect(s.running);
  rewrite(s.path, counterDefinition({ version: '1.1.0' }));
  const next = await replace(t, { ...s.options, replaces: s.running });
  await collect(next);
  next.dismiss('fin');
  await next.close();
  assert.equal(secrets.size, 1 + 3 + 3, 'the agent token, three tokens and three marks');
  assert.ok(s.lines.some((l) => l === 'stopped, for the app to start again in its place'));
  assert.ok(s.lines.some((l) => l === "Fin's access was taken away while the app runs"));
  assert.ok(s.lines.some((l) => l === 'stopped'));
  for (const line of s.lines) for (const secret of secrets) assert.ok(!line.includes(secret), `a log line holds a secret: ${line.replace(secret, '<secret>')}`);
});

test('serving says whether an app serves: before, during and after a start in its place, and after each kind of rejection', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin' }];
  const s = await started(t, { people });
  assert.equal(s.running.serving, true, 'before a start in its place');
  // Refused before the running app was touched: it still serves.
  rewrite(s.path, counterDefinition({ id: 'com.example.other' }));
  await assert.rejects(runApp({ ...s.options, replaces: s.running }), (e: unknown) => e instanceof HostError && e.code === 'host.options');
  assert.equal(s.running.serving, true, 'after a refusal');
  rewrite(s.path, counterDefinition({ version: '1.1.0' }));
  let inGap: boolean | undefined;
  inPlaceHooks.gap = () => {
    inGap = s.running.serving;
  };
  const next = await replace(t, { ...s.options, replaces: s.running });
  assert.equal(inGap, false, 'during the gap the old app no longer serves');
  assert.equal(s.running.serving, false, 'the replaced app');
  assert.equal(next.serving, true, 'the app started in its place');

  // A failure after the close: neither serves.
  inPlaceHooks.gap = () => writeFileSync(join(s.dir, 'data', 'apps', 'com.example.hostcounter', 'lock'), `${process.ppid}\n`);
  t.after(() => rmSync(join(s.dir, 'data', 'apps', 'com.example.hostcounter', 'lock'), { force: true }));
  await assert.rejects(runApp({ ...s.options, replaces: next }), (e: unknown) => e instanceof HostError && e.code === 'host.data');
  assert.equal(next.serving, false, 'after a failure once it had closed');
  rmSync(join(s.dir, 'data', 'apps', 'com.example.hostcounter', 'lock'), { force: true });
  inPlaceHooks.gap = undefined;

  // A close in place that failed, and a stop asked during the start: neither serves.
  for (const [what, hook] of [
    ['a close that failed', { closing: () => Promise.reject(new Error('the disk failed')) }],
    ['a stop asked meanwhile', { gap: () => void 0 }],
  ] as const) {
    const fresh = await runApp({ ...s.options });
    t.after(() => fresh.close());
    if ('gap' in hook) inPlaceHooks.gap = () => fresh.close();
    else inPlaceHooks.closing = hook.closing;
    await assert.rejects(runApp({ ...s.options, replaces: fresh }));
    inPlaceHooks.gap = undefined;
    inPlaceHooks.closing = undefined;
    assert.equal(fresh.serving, false, what);
  }
  const last = await runApp({ ...s.options });
  assert.equal(last.serving, true);
  const closing = last.close();
  assert.equal(last.serving, false, 'from the moment it is closed');
  await closing;
  assert.equal(last.serving, false);
});

test('every method that acts on an app that was replaced throws host.replaced, does nothing and logs nothing; close resolves and does nothing', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin' }];
  const s = await started(t, { people });
  const owner = await openAllowing(s.running.url);
  t.after(() => owner.close());
  let inGap: unknown;
  inPlaceHooks.gap = () => {
    try {
      s.running.dismiss('fin');
    } catch (e) {
      inGap = e;
    }
  };
  const next = await replace(t, { ...s.options, replaces: s.running });
  assert.ok(inGap instanceof HostError && inGap.code === 'host.replaced' && /being replaced/.test(inGap.message), 'between the close and the new app, a dismissal is refused rather than lost');
  const lines = s.lines.length;
  const calls: [string, () => unknown][] = [
    ['dismiss', () => s.running.dismiss('fin')],
    ['setOnline', () => s.running.setOnline(false)],
    ['deliver', () => s.running.deliver('clock', 'tick', {})],
    ['answer', () => s.running.answer('clock', 'now', { value: 1 })],
  ];
  for (const [what, call] of calls) {
    assert.throws(call, (e: unknown) => e instanceof HostError && e.code === 'host.replaced' && e.message === 'This app was replaced by an app started in its place, so nothing was done. Use the app that serves in its place.', what);
  }
  assert.equal(s.lines.length, lines, 'nothing is logged');
  const fin = await openAllowing(next.people.find((p) => p.id === 'fin')!.urls['browser']!);
  t.after(() => fin.close());
  assert.equal(fin.status?.['state'], 'ready', 'Fin keeps access in the app that serves');
  await s.running.close();
  await s.running.closed;
  assert.equal(next.serving, true, 'closing the replaced app leaves the app in its place serving');
  assert.equal((await pageAt(next.url)).status, 200);
  assert.ok(!s.lines.slice(lines).some((l) => l === 'stopped' || /access was taken away|offline|address of Fin/.test(l)), 'neither the calls nor the close did anything');

  // After a start in place that failed once the app had closed, the methods say that nothing serves.
  inPlaceHooks.gap = () => writeFileSync(join(s.dir, 'data', 'apps', 'com.example.hostcounter', 'lock'), `${process.ppid}\n`);
  t.after(() => rmSync(join(s.dir, 'data', 'apps', 'com.example.hostcounter', 'lock'), { force: true }));
  await assert.rejects(runApp({ ...s.options, replaces: next }));
  assert.throws(() => next.dismiss('fin'), (e: unknown) => e instanceof HostError && e.code === 'host.replaced' && /that start failed/.test(e.message));
  await next.close();
});

test('what the old app was still answering is ended before the new one serves, so the bounds hold across the change', async (t) => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin' }];
  const s = await started(t, { people });
  const port = portOf(s.running);
  const fin = new URL(s.running.people[1]!.urls['browser']!).pathname;
  // Requests a member holds open by sending only part of their bodies: each is counted at the address while it lasts.
  const held = await Promise.all(
    [0, 1, 2].map(
      () =>
        new Promise<{ closed: boolean }>((resolve) => {
          const state = { closed: false };
          const socket = connect(port, '127.0.0.1', () => {
            socket.write(`POST ${fin}info HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`);
            setImmediate(() => resolve(state));
          });
          socket.on('error', () => {});
          socket.on('close', () => (state.closed = true));
        }),
    ),
  );
  const next = await replace(t, { ...s.options, replaces: s.running });
  await eventually(() => held.every((h) => h.closed), (v) => v, 'the held requests to be ended');
  assert.equal((await pageAt(next.people[1]!.urls['browser']!)).status, 200);
});

test('the network state set through the controls is carried over when the options do not give online, as it is once the old app has closed; options that give it win', async (t) => {
  const OFFLINE = 'the host starts offline: services cannot be reached';
  const ONLINE_AGAIN = 'the host is online again';
  // Set before the start in place.
  const s = await started(t);
  s.running.setOnline(false);
  let mark = s.lines.length;
  const next = await replace(t, { ...s.options, replaces: s.running });
  assert.ok(s.lines.slice(mark).includes(OFFLINE), 'the new app starts offline, as the app it replaces was');
  mark = s.lines.length;
  next.setOnline(false);
  assert.deepEqual(s.lines.slice(mark), [], 'it is offline already, so nothing changes');
  next.setOnline(true);
  assert.deepEqual(s.lines.slice(mark), [ONLINE_AGAIN]);

  // Set while the old app closes in place: what holds when the handover is taken is what is carried.
  const late = await started(t);
  inPlaceHooks.closing = () => late.running.setOnline(false);
  mark = late.lines.length;
  const afterLate = await replace(t, { ...late.options, replaces: late.running });
  inPlaceHooks.closing = undefined;
  assert.ok(late.lines.slice(mark).includes(OFFLINE));
  afterLate.setOnline(true);
  assert.equal(late.lines.at(-1), ONLINE_AGAIN);

  // Options that give online win over what the app replaced had.
  const given = await started(t);
  given.running.setOnline(false);
  mark = given.lines.length;
  const online = await replace(t, { ...given.options, online: true, replaces: given.running });
  assert.ok(!given.lines.slice(mark).includes(OFFLINE), 'online: true starts the new app online');
  mark = given.lines.length;
  online.setOnline(true);
  assert.deepEqual(given.lines.slice(mark), [], 'it is online already');
  const offline = await replace(t, { ...given.options, online: false, replaces: online });
  assert.ok(given.lines.slice(mark).includes(OFFLINE), 'online: false starts it offline, although the app replaced was online');
  mark = given.lines.length;
  offline.setOnline(false);
  assert.deepEqual(given.lines.slice(mark), [], 'it is offline already');

  // An app replaced while online gives an app that is online.
  const plain = await started(t);
  mark = plain.lines.length;
  const plainNext = await replace(t, { ...plain.options, replaces: plain.running });
  assert.ok(!plain.lines.slice(mark).includes(OFFLINE));
  plainNext.setOnline(true);
  assert.deepEqual(plain.lines.slice(mark).filter((l) => l === ONLINE_AGAIN), []);
});
