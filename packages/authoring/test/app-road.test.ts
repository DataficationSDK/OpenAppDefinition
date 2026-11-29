/**
 * The road from the chat's page to a draft's running app, in one process:
 * the page's view of the real app, polls that start nothing, a permission
 * request carried to the person and their answer carried back, and every
 * bound on what a page may send and get. The bounds are shown against a
 * stand-in for a running app at a loopback address, which says exactly
 * what the test needs and answers nothing it is not told to.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { MAX_HOST_ENTRIES, MAX_IN_FLIGHT, MAX_MESSAGE_CHARS, MAX_ROAD_STATES, MAX_TREE_CHARS, pageMessage } from '../src/app-road.ts';
import { OwnerRecords, RECORD_FILE } from '../src/server-owner.ts';
import { ADD_PERMISSION, counter, tempRoot } from './drafts-fixtures.ts';
import { HELLO, createDraft, eventually, inThisProcess, press, running, textsOf } from './server-owner-helpers.ts';

test('the chat page of the owner: hello gets the tree, a press changes it, a poll gets only what is new, and the browser address is the one that runs', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  const first = running(await h.road.view('counter', { since: -1, message: HELLO, start: true }));
  assert.equal(first.started, true);
  assert.match(textsOf(first.tree), /Count 0/);
  assert.equal(first.version, '1.0.0');
  assert.equal(first.current, true);
  const pressed = running(await h.road.view('counter', { since: first.revision!, message: press(first.tree, 'Add one', 7) }));
  assert.equal(pressed.id, 7);
  assert.deepEqual((pressed.result as { ok: boolean }).ok, true);
  assert.match(textsOf(pressed.tree), /Count 1/);
  assert.equal(pressed.epoch, first.epoch);
  const poll = running(await h.road.view('counter', { since: pressed.revision! }));
  assert.equal(poll.tree, undefined);
  const browser = await h.road.browserAddress('counter');
  assert.ok(browser.ok);
  assert.equal(browser.started, false);
  assert.equal(browser.url, (await h.drafts.exclusive('counter', () => h.runs.open('counter'))).ok ? (await h.runs.locate('counter'))!.browser : '');
  // The chat's address is a device of its own beside the browser's.
  const at = (await h.runs.locate('counter'))!;
  assert.notEqual(at.chat, at.browser);
  assert.equal(new URL(at.chat).port, new URL(at.browser).port);
});

test('a section the person chooses in the chat page reaches the app by its key, also from a page of an earlier version that names it by its view', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  const base = counter();
  const visual = (base['surfaces'] as { visual: { views: Record<string, unknown> } }).visual;
  await createDraft(
    h.drafts,
    'places',
    counter({
      state: { ...(base['state'] as Record<string, unknown>), places: { type: 'string[]', initial: ['a', 'b'], description: 'The places.' } },
      surfaces: {
        visual: {
          ...visual,
          navigation: [
            { view: 'home', label: 'Count' },
            { each: { in: 'state.places', as: 'p', key: 'p' }, view: 'place', with: { id: '=p' }, label: '=`Place ${p}`' },
          ],
          views: { ...visual.views, place: { title: 'Place', input: { id: { type: 'string' } }, body: { control: 'core:text', props: { value: '=`At ${view.id}`' } } } },
        },
      },
    }),
  );
  const first = running(await h.road.view('places', { since: -1, message: HELLO, start: true }));
  const sections = (first.tree as { sections: { key: string; label: string }[] }).sections;
  assert.deepEqual(sections.map((s) => s.label), ['Count', 'Place a', 'Place b']);
  const chosen = running(await h.road.view('places', { since: first.revision!, message: JSON.stringify({ v: 2, type: 'section', id: 3, key: sections[2]!.key }) }));
  assert.equal(chosen.id, 3);
  assert.equal((chosen.result as { ok: boolean }).ok, true);
  assert.match(textsOf(chosen.tree), /At b/);
  const back = running(await h.road.view('places', { since: chosen.revision!, message: JSON.stringify({ v: 2, type: 'section', id: 4, view: 'home' }) }));
  assert.equal((back.result as { ok: boolean }).ok, true);
  assert.match(textsOf(back.tree), /Count 0/);
});

test('a view without start starts nothing and closes nothing, also when three other drafts run', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts, { maxRunning: 3 });
  for (const n of ['one', 'two', 'three', 'four']) await createDraft(h.drafts, n, counter({ id: `com.example.${n}` }));
  for (const n of ['one', 'two', 'three']) assert.ok((await h.drafts.exclusive(n, () => h.runs.open(n))).ok);
  assert.deepEqual((await h.road.view('four', { since: -1 })), { ok: true, state: 'asleep' });
  assert.deepEqual((await h.road.view('four', { since: -1, message: HELLO })), { ok: true, state: 'asleep' });
  assert.deepEqual((await h.road.view('four', { since: -1, message: HELLO, start: false })), { ok: true, state: 'asleep' });
  assert.deepEqual(h.runs.running().sort(), ['one', 'three', 'two']);
  assert.equal(await h.runs.where('four'), 'nowhere');
});

test('a permission request of the app reaches the page, a page that begins again gets it again, and the person\'s answer goes back through the road and the app goes on', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  const [capabilities, grants] = ADD_PERMISSION.map((op) => op.value);
  await createDraft(h.drafts, 'weather', counter({ capabilities, grants }));
  const asked = running(await h.road.view('weather', { since: -1, message: HELLO, start: true }));
  const request = (asked.host ?? []).find((m) => (m as { type?: string }).type === 'request') as { id: string; kind: string; requests: { key: string }[] } | undefined;
  assert.ok(request !== undefined, JSON.stringify(asked.host));
  assert.equal(request.kind, 'approve');
  assert.deepEqual(request.requests.map((r) => r.key), ['readForecast']);
  // Nothing is allowed by the road: the app waits for the person.
  assert.equal(asked.tree === undefined || !/Count 0/.test(textsOf(asked.tree)), true);
  const again = running(await h.road.view('weather', { since: -1, message: HELLO }));
  assert.ok((again.host ?? []).some((m) => (m as { id?: string }).id === request.id));
  assert.deepEqual(await h.road.answer('weather', request.id, { readForecast: {} }), { ok: true });
  let tree: unknown;
  await eventually(async () => {
    const v = running(await h.road.view('weather', { since: -1 }));
    tree = v.tree;
    return tree !== undefined && /Count 0/.test(textsOf(tree));
  }, 'the app to open once allowed');
  const after = running(await h.road.view('weather', { since: -1, message: HELLO }));
  assert.ok(!(after.host ?? []).some((m) => (m as { type?: string; id?: string }).type === 'request' && (m as { id?: string }).id === request.id));
  const twice = await h.road.answer('weather', request.id, { readForecast: {} });
  assert.equal(twice.ok, false);
  assert.equal(!twice.ok && twice.code, 'bad-message');
});

/** A stand-in for a running app at a loopback address: it proves itself with its mark and says what the test tells it. */
interface Stand {
  chat: string;
  browser: string;
  mark: string;
  /** Every request it was sent: method and path. */
  seen: string[];
  /** Messages posted to its view. */
  posted: string[];
  push(event: string, data: string): void;
  /** What it sends a stream that connects, after the first event. */
  onConnect: string[];
  files: Map<string, { type: string; body: Buffer }>;
  info: string;
}

async function stand(t: { after(fn: () => void): void }): Promise<Stand> {
  const chatToken = 'C'.repeat(43);
  const browserToken = 'B'.repeat(43);
  const mark = 'K'.repeat(43);
  const streams = new Set<ServerResponse>();
  const s: Stand = { chat: '', browser: '', mark, seen: [], posted: [], onConnect: [], files: new Map(), info: '{}', push: () => {} };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    s.seen.push(`${req.method} ${req.url}`);
    const prefix = `/${chatToken}/`;
    const url = req.url ?? '';
    if (!url.startsWith(prefix)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const rest = url.slice(prefix.length);
    if (req.method === 'GET' && rest === '') {
      res.writeHead(200, { 'content-type': 'text/html', 'OAD-Mark': mark, 'OAD-Run': '1' });
      res.end('page');
      return;
    }
    if (req.method === 'GET' && rest === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: connection\ndata: ${JSON.stringify({ id: 'conn-1', run: 1, mark })}\n\n`);
      for (const e of s.onConnect) res.write(e);
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (req.method === 'GET' && rest.startsWith('files/')) {
      const f = s.files.get(rest.slice(6));
      if (f === undefined) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': f.type, 'content-length': String(f.body.length) });
      res.end(f.body);
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => (body += d));
    req.on('end', () => {
      if (rest.startsWith('view/')) {
        s.posted.push(body);
        res.writeHead(204);
        res.end();
      } else if (rest === 'info') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(s.info);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  s.chat = `http://127.0.0.1:${port}/${chatToken}/`;
  s.browser = `http://127.0.0.1:${port}/${browserToken}/`;
  s.push = (event, data) => {
    for (const r of streams) r.write(`event: ${event}\ndata: ${data}\n\n`);
  };
  t.after(() => {
    for (const r of streams) r.destroy();
    server.close();
  });
  return s;
}

const treeOf = (revision: number, text: string): string => JSON.stringify({ v: 2, type: 'tree', tree: { form: 'page', revision, ended: false, end: null, sections: null, views: [{ body: { key: 'k1', control: 'core:text', props: { value: text } } }], depth: 1 } });

/** A draft whose record says the stand-in runs it, in a live process of another program. */
async function standing(t: { after(fn: () => void | Promise<void>): void }, callWaitMs?: number) {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts, callWaitMs === undefined ? {} : { callWaitMs });
  await createDraft(h.drafts, 'counter', counter());
  const s = await stand(t);
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  t.after(() => void other.kill('SIGKILL'));
  const disk = (await new OwnerRecords(h.drafts).digests('counter'))!;
  mkdirSync(join(drafts, 'counter', '.oad'), { recursive: true, mode: 0o700 });
  writeFileSync(join(drafts, 'counter', '.oad', RECORD_FILE), JSON.stringify({ draft: 'counter', pid: other.pid, started: new Date().toISOString(), browser: s.browser, chat: s.chat, mark: s.mark, run: 1, version: '1.0.0', runs: disk, seen: disk }), { mode: 0o600 });
  return { h, s };
}

test('what a page sends is checked before the app sees it: too long, not a message of the protocol a page may send, or not a draft name', async (t) => {
  const { h, s } = await standing(t);
  s.onConnect.push(`event: view\ndata: ${treeOf(1, 'Count 0')}\n\n`);
  assert.ok(running(await h.road.view('counter', { since: -1, message: HELLO })).tree);
  const long = JSON.stringify({ v: 2, type: 'event', id: 1, key: 'k', name: 'press', payload: 'x'.repeat(MAX_MESSAGE_CHARS) });
  const refusedLong = await h.road.view('counter', { since: -1, message: long });
  assert.equal(!refusedLong.ok && refusedLong.code, 'too-large');
  const bad = [
    'not json',
    JSON.stringify({ v: 1, type: 'event', id: 1, key: 'k', name: 'press' }),
    JSON.stringify({ v: 2, type: 'tree', tree: {} }),
    JSON.stringify({ v: 2, type: 'event', id: -1, key: 'k', name: 'press' }),
    JSON.stringify({ v: 2, type: 'event', id: 1, key: 'k', name: 'press', state: 'x' }),
    JSON.stringify({ v: 2, type: 'input', id: 1, key: 'k', prop: 'value' }),
    JSON.stringify({ v: 2, type: 'answer', id: 1, question: 'q', yes: 'yes' }),
    JSON.stringify({ v: 2, type: 'event', id: 1, key: 'k', name: 'n'.repeat(129) }),
    JSON.stringify([1, 2]),
  ];
  for (const text of bad) {
    const r = await h.road.view('counter', { since: -1, message: text });
    assert.equal(!r.ok && r.code, 'bad-message', text.slice(0, 80));
  }
  assert.deepEqual(s.posted, [], 'the app was sent none of them');
  for (const input of [{ since: -2 }, { since: 1.5 }, { since: 0, start: 'yes' }] as never[]) {
    const r = await h.road.view('counter', input);
    assert.equal(!r.ok && r.code, 'bad-message');
  }
  for (const name of ['../counter', 'Counter', '', 'missing']) {
    const r = await h.road.view(name, { since: -1 });
    assert.equal(!r.ok && r.code, 'unknown-app', name);
  }
  // A message that passes is sent on rewritten, with an id of the road's own, and the page's id comes back.
  const pending = h.road.view('counter', { since: 1, message: JSON.stringify({ v: 2, type: 'event', id: 41, key: 'k1', name: 'press' }) });
  await eventually(() => s.posted.length === 1, 'the press to reach the app');
  const sent = JSON.parse(s.posted[0]!) as { id: number };
  assert.deepEqual(Object.keys(sent).sort(), ['id', 'key', 'name', 'type', 'v']);
  s.push('view', treeOf(2, 'Count 1'));
  s.push('view', JSON.stringify({ v: 2, type: 'result', id: sent.id, result: { ok: true } }));
  const done = running(await pending);
  assert.equal(done.id, 41);
  assert.equal(textsOf(done.tree), 'Count 1');
  assert.equal(pageMessage(JSON.stringify({ v: 2, type: 'hello', id: 3 })), undefined);
  // A section is named by its key. A page of an earlier version names it by its view, which is sent on as the key.
  assert.deepEqual(pageMessage(JSON.stringify({ v: 2, type: 'section', id: 4, key: '@1["c1"]' })), { type: 'section', id: 4, key: '@1["c1"]' });
  assert.deepEqual(pageMessage(JSON.stringify({ v: 2, type: 'section', id: 5, view: 'plants' })), { type: 'section', id: 5, key: 'plants' });
  assert.equal(pageMessage(JSON.stringify({ v: 2, type: 'section', id: 6, key: 'plants', view: 'plants' })), undefined);
  assert.equal(pageMessage(JSON.stringify({ v: 2, type: 'section', id: 7, key: 'k'.repeat(513) })), undefined);
  assert.equal(pageMessage(JSON.stringify({ v: 2, type: 'section', id: 8 })), undefined);
});

test('the bounds of the road: calls in flight, the wait for a result, the size of a tree, of what the host says, of a picture and of App info', async (t) => {
  const { h, s } = await standing(t, 1500);
  s.onConnect.push(`event: view\ndata: ${treeOf(1, 'Count 0')}\n\n`);
  running(await h.road.view('counter', { since: -1, message: HELLO }));
  // Calls that wait for a result the app never sends: at most MAX_IN_FLIGHT at once, then each ends with no-answer.
  const waiting = Array.from({ length: MAX_IN_FLIGHT }, (_, i) => h.road.view('counter', { since: 1, message: JSON.stringify({ v: 2, type: 'back', id: i }) }));
  await eventually(() => s.posted.length === MAX_IN_FLIGHT, 'every call to reach the app');
  const ninth = await h.road.view('counter', { since: 1 });
  assert.equal(!ninth.ok && ninth.code, 'busy');
  for (const r of await Promise.all(waiting)) assert.equal(!r.ok && r.code, 'no-answer');
  assert.ok(running(await h.road.view('counter', { since: 1 })));

  // A tree of more than MAX_TREE_CHARS as JSON is not returned; one within is.
  s.push('view', treeOf(2, 'x'.repeat(MAX_TREE_CHARS)));
  await eventually(async () => {
    const r = await h.road.view('counter', { since: 1 });
    return !r.ok && r.code === 'too-large';
  }, 'the large tree to be refused');
  s.push('view', treeOf(3, 'y'.repeat(MAX_TREE_CHARS - 500)));
  await eventually(async () => {
    const r = await h.road.view('counter', { since: 2 });
    return r.ok && r.state === 'running' && r.revision === 3;
  }, 'the tree within the bound');

  // What the host says: at most MAX_HOST_ENTRIES entries, each of a bounded size; a request too large keeps its id and kind.
  s.push('host', JSON.stringify({ type: 'request', id: 'big-1', kind: 'approve', requests: [{ key: 'k', reason: 'r'.repeat(40_000) }] }));
  for (let i = 0; i < 40; i++) s.push('host', JSON.stringify({ type: 'status', state: 'ready', n: i }));
  let host: unknown[] = [];
  await eventually(async () => {
    const r = running(await h.road.view('counter', { since: 3 }));
    host = r.host ?? [];
    return host.length === MAX_HOST_ENTRIES;
  }, 'what the host said');
  assert.deepEqual(host[0], { type: 'request', id: 'big-1', kind: 'approve', tooLarge: true });
  assert.ok(host.every((m) => JSON.stringify(m).length < 16_384));
  // The request still waits, and comes again; what was said comes once.
  const next = running(await h.road.view('counter', { since: 3 }));
  assert.deepEqual(next.host, [{ type: 'request', id: 'big-1', kind: 'approve', tooLarge: true }]);

  // A picture: an image type only, at most 512 KiB; the uri is one segment of the path, whatever it holds.
  s.files.set('small', { type: 'image/png', body: Buffer.alloc(10, 1) });
  s.files.set('large', { type: 'image/png', body: Buffer.alloc(600 * 1024, 1) });
  s.files.set('script', { type: 'image/svg+xml', body: Buffer.from('<svg/>') });
  const small = await h.road.file('counter', 'small');
  assert.deepEqual(small, { ok: true, mediaType: 'image/png', base64: Buffer.alloc(10, 1).toString('base64') });
  const large = await h.road.file('counter', 'large');
  assert.equal(!large.ok && large.code, 'too-large');
  const svg = await h.road.file('counter', 'script');
  assert.equal(!svg.ok && svg.code, 'bad-message');
  await h.road.file('counter', '../../etc/passwd');
  assert.ok(s.seen.some((l) => l.endsWith(`/files/${encodeURIComponent('../../etc/passwd')}`)));
  assert.ok(!s.seen.some((l) => l.includes('/etc/passwd') && !l.includes('%2F')));

  // App info: an answer of more than the bound is not returned.
  s.info = JSON.stringify({ log: 'l'.repeat(120_000) });
  const info = await h.road.info('counter', { part: 'log' });
  assert.equal(!info.ok && info.code, 'too-large');
  s.info = JSON.stringify({ part: 'about' });
  assert.deepEqual(await h.road.info('counter', { part: 'about' }), { ok: true, value: { part: 'about' } });
  const badInfo = await h.road.info('counter', [] as never);
  assert.equal(!badInfo.ok && badInfo.code, 'bad-message');

  // The road connects only to the address of a record that proved itself: every request went to the stand-in's chat address.
  assert.ok(s.seen.every((l) => l.includes(`/${'C'.repeat(43)}/`) || l.includes('/' + 'C'.repeat(43))));
});

test('a start the road asks for waits a bounded time, and a page answer that is not plain JSON within its bound is refused', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts, { callWaitMs: 1500 });
  await createDraft(h.drafts, 'counter', counter());
  let release!: () => void;
  const held = h.drafts.exclusive('counter', () => new Promise<void>((r) => (release = r)));
  const slow = await h.road.view('counter', { since: -1, message: HELLO, start: true });
  assert.equal(!slow.ok && slow.code, 'no-answer');
  release();
  await held;
  const tooBig = await h.road.answer('counter', 'id', { x: 'y'.repeat(70_000) });
  assert.equal(!tooBig.ok && tooBig.code, 'too-large');
  const notId = await h.road.answer('counter', 5, {});
  assert.equal(!notId.ok && notId.code, 'bad-message');
  const asleep = await h.road.answer('counter', 'id', {});
  assert.equal(!asleep.ok && asleep.code, 'not-started');
});

test("a file the person chose goes to the app within the host's own limits, and the host's words come back when it refuses", async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  running(await h.road.view('counter', { since: -1, message: HELLO, start: true }));
  const ok = await h.road.upload('counter', { name: 'dot.png', mediaType: 'image/png', data: Buffer.alloc(16, 7).toString('base64') });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const notBase64 = await h.road.upload('counter', { name: 'dot.png', mediaType: 'image/png', data: '***' });
  assert.deepEqual(notBase64, { ok: false, code: 'bad-message', message: 'The file content is not base64.' });
  const huge = await h.road.upload('counter', { name: 'big.png', mediaType: 'image/png', data: 'A'.repeat(14 * 1024 * 1024 + 4) });
  assert.equal(!huge.ok && huge.code, 'too-large');
  const shapeless = await h.road.upload('counter', { name: 5, mediaType: 'image/png', data: '' } as never);
  assert.equal(!shapeless.ok && shapeless.code, 'bad-message');
});

test('a start that needs room closes the app used least recently, where the person acting in it through the road is use and a poll is not', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts, { maxRunning: 3 });
  for (const n of ['a', 'b', 'c', 'd']) await createDraft(h.drafts, n, counter({ id: `com.example.${n}` }));
  for (const n of ['a', 'b', 'c']) assert.ok((await h.drafts.exclusive(n, () => h.runs.open(n))).ok);
  // The person presses in "a", the app opened first; "b" is only polled.
  const hello = running(await h.road.view('a', { since: -1, message: HELLO }));
  const pressed = running(await h.road.view('a', { since: hello.revision!, message: press(hello.tree, 'Add one', 1) }));
  assert.match(textsOf(pressed.tree), /Count 1/);
  running(await h.road.view('b', { since: -1, message: HELLO }));
  for (let i = 0; i < 3; i++) running(await h.road.view('b', { since: -1 }));
  const started = running(await h.road.view('d', { since: -1, message: HELLO, start: true }));
  assert.equal(started.started, true);
  assert.deepEqual(h.runs.running().sort(), ['a', 'c', 'd']);
  assert.deepEqual(await h.road.view('b', { since: -1 }), { ok: true, state: 'asleep' });
});

test('the road keeps nothing for a name that is not a draft\'s, drops a state with no link and nothing under way at once, and keeps at most MAX_ROAD_STATES', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'a', counter());
  for (let i = 0; i < 500; i++) {
    const r = await h.road.view(`x${i.toString(36)}`, { since: 0 });
    assert.deepEqual(r, { ok: false, code: 'unknown-app', message: 'There is no app by this name.' });
  }
  assert.equal(h.road.states(), 0);
  assert.deepEqual(await h.road.view('a', { since: -1 }), { ok: true, state: 'asleep' });
  assert.equal(h.road.states(), 0);
  // Drafts whose starts all wait for the draft: each holds a call under way, and one more than the bound is refused as busy.
  const names = Array.from({ length: MAX_ROAD_STATES + 1 }, (_, i) => `d${i}`);
  for (const n of names) {
    mkdirSync(join(drafts, n));
    writeFileSync(join(drafts, n, 'app.oad.json'), 'not an app');
  }
  const releases: (() => void)[] = [];
  const held = names.map((n) => h.drafts.exclusive(n, () => new Promise<void>((r) => releases.push(r))));
  await eventually(() => releases.length === names.length, 'every draft to be held');
  const calls = names.slice(0, MAX_ROAD_STATES).map((n) => h.road.view(n, { since: -1, start: true }));
  await eventually(() => h.road.states() === MAX_ROAD_STATES, 'a state for each call under way');
  assert.equal((await h.road.view(names.at(-1)!, { since: -1, start: true }) as { code?: string }).code, 'busy');
  assert.equal(h.road.states(), MAX_ROAD_STATES);
  for (const r of releases) r();
  await Promise.all(held);
  for (const r of await Promise.all(calls)) assert.equal((r as { code?: string }).code, 'not-started');
  assert.equal(h.road.states(), 0);
});

test('a message the road would send on longer than the session takes is refused as too large at once, and the words of a refusal say what is so: no app only where there is none', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts, { callWaitMs: 20_000 });
  await createDraft(h.drafts, 'counter', counter());
  const v = running(await h.road.view('counter', { since: -1, message: HELLO, start: true }));
  const base = JSON.parse(press(v.tree, 'Add one', 0)) as Record<string, unknown>;
  // Lone surrogates are written six times longer as JSON: within the bound as sent, beyond it as sent on.
  const message = JSON.stringify({ ...base, payload: '\ud800'.repeat(11_000) }).replace(/\\ud800/g, '\ud800');
  assert.ok(message.length < MAX_MESSAGE_CHARS);
  const at = Date.now();
  const r = await h.road.view('counter', { since: -1, message });
  assert.deepEqual(r, { ok: false, code: 'too-large', message: 'That was too large to send to the app.' });
  assert.ok(Date.now() - at < 10_000);
  // The folder of a running app moved away: its files cannot be read, and it is not said that there is no app.
  renameSync(join(drafts, 'counter'), join(drafts, 'moved'));
  try {
    assert.deepEqual(await h.road.view('counter', { since: -1 }), { ok: false, code: 'unreachable', message: 'The app\'s files cannot be read just now. Try again in a moment.' });
  } finally {
    renameSync(join(drafts, 'moved'), join(drafts, 'counter'));
  }
});

test('the road connects only to an address of this computer of the form a start gives, whatever where the app runs says', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  // A server on this computer that counts every request: had the check been passed, the road would have come here and nowhere else.
  let reached = 0;
  const server = createServer((_req, res) => {
    reached++;
    res.writeHead(503);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const port = (server.address() as AddressInfo).port;
  for (const address of [`http://127.0.0.1:${port}/short/`, `http://127.0.0.1:${port}/${'A'.repeat(43)}/more/`, `http://127.0.0.1:${port}/${'A'.repeat(43)}`]) {
    Object.assign(h.runs, { locate: async () => ({ here: false, browser: address, chat: address, mark: 'M'.repeat(43), run: 1, version: '1.0.0', current: true }) });
    assert.deepEqual(await h.road.view('counter', { since: -1, message: HELLO }), { ok: false, code: 'unreachable', message: 'The app cannot be reached just now. Try again in a moment.' }, address);
    assert.equal((await h.road.browserAddress('counter')).ok, false, address);
  }
  assert.equal(reached, 0);
});

/** A step the host puts to the person, as the host's stream carries it. */
const stepOf = (id: string): string => JSON.stringify({ type: 'request', id, kind: 'interaction', request: { interaction: { kind: 'pickFiles', accept: ['any'], multiple: false }, app: { id: 'com.example.papers', instance: 'i', name: 'Papers' }, alias: 'files', part: [], person: { id: 'owner', name: 'Owner' }, agent: null } });

test('a press whose act puts a step to the person is answered when the step is put: the app as it is, the step in its listing, and no result', async (t) => {
  // The road's own bound on a result, as it is in use.
  const { h, s } = await standing(t);
  s.onConnect.push(`event: view\ndata: ${treeOf(1, 'Count 0')}\n\n`);
  running(await h.road.view('counter', { since: -1, message: HELLO }));
  const pending = h.road.view('counter', { since: 1, message: JSON.stringify({ v: 2, type: 'event', id: 7, key: 'k1', name: 'press' }) });
  await eventually(() => s.posted.length === 1, 'the press to reach the app');
  const sent = JSON.parse(s.posted[0]!) as { id: number };
  const put = Date.now();
  s.push('view', treeOf(2, 'Choosing'));
  s.push('host', stepOf('step-1'));
  const answered = running(await pending);
  const took = Date.now() - put;
  assert.ok(took < 5_000, `answered ${took} ms after the step was put, long before the bound of a result`);
  assert.equal(answered.id, 7, 'the answer is to what the page sent');
  assert.equal('result' in answered, false, 'no result is given for what was sent');
  assert.equal(answered.waitsOnStep, true);
  assert.deepEqual((answered.host as { id: string; kind: string }[]).map((m) => [m.id, m.kind]), [['step-1', 'interaction']]);
  // The step is in the listing as a poll gives it, until it is withdrawn; the result that follows needs no delivery.
  const poll = running(await h.road.view('counter', { since: answered.revision ?? 1 }));
  assert.deepEqual((poll.host as { id: string }[]).map((m) => m.id), ['step-1']);
  s.push('host', JSON.stringify({ type: 'withdrawn', id: 'step-1' }));
  s.push('view', treeOf(3, 'Count 1'));
  s.push('view', JSON.stringify({ v: 2, type: 'result', id: sent.id, result: { ok: true } }));
  await eventually(async () => {
    const r = running(await h.road.view('counter', { since: 2 }));
    assert.equal(r.id, undefined);
    return r.revision === 3 && !(r.host ?? []).some((m) => (m as { type: string }).type === 'request');
  }, 'the step to end and the app to go on');
});

test('a press whose act never ends is still answered no-answer at the bound, and a permission asked meanwhile does not answer it', async (t) => {
  const { h, s } = await standing(t, 1500);
  s.onConnect.push(`event: view\ndata: ${treeOf(1, 'Count 0')}\n\n`);
  running(await h.road.view('counter', { since: -1, message: HELLO }));
  const sentAt = Date.now();
  const pending = h.road.view('counter', { since: 1, message: JSON.stringify({ v: 2, type: 'event', id: 8, key: 'k1', name: 'press' }) });
  await eventually(() => s.posted.length === 1, 'the press to reach the app');
  s.push('host', JSON.stringify({ type: 'request', id: 'ask-1', kind: 'approve', requests: [{ key: 'k', reason: 'r' }] }));
  const r = await pending;
  assert.equal(!r.ok && r.code, 'no-answer');
  assert.ok(Date.now() - sentAt >= 1500, 'not before the bound');
});
