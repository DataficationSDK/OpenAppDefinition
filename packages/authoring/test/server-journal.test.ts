/**
 * The record of calls the tool server keeps in the drafts folder: what a
 * line holds, that nothing a caller wrote reaches it unchecked, its turn-over
 * at its bound, and that a record that cannot be written never stops a call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { serveAuthoringStdio } from '../src/serve.ts';
import { createAuthoringServer } from '../src/server.ts';
import { CALLS_FILE, CallJournal, KEPT_CALLS_FILE, MAX_DIAGNOSTIC_CODES, callRecord } from '../src/server-journal.ts';
import type { CallRecord } from '../src/server-journal.ts';
import { broken, counter, listing, tempRoot } from './drafts-fixtures.ts';
import { connected } from './server-helpers.ts';

const MARKER = 'PRIVATE-WORDS-8812';
const START = Date.UTC(2026, 0, 2, 3, 4, 5);

/** A clock that moves 125 ms each time it is read, from a fixed moment. */
function steppingClock(): () => number {
  let now = START;
  return () => {
    const v = now;
    now += 125;
    return v;
  };
}

function linesOf(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  assert.ok(text === '' || text.endsWith('\n'), 'the record ends in the middle of a line');
  return text
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test('a line for each call: when it arrived, how long it took, its sizes and whether it was refused', async (t) => {
  const c = await connected(t, { recordCalls: true, clock: steppingClock() });
  const topic = await c.call('guide', { topic: 'state' });
  assert.equal(topic.isError, false);
  const missing = await c.call('read_app', { name: 'not-there' });
  assert.equal(missing.isError, true);
  await c.served.close();
  const path = join(c.folder, CALLS_FILE);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const lines = linesOf(path);
  assert.deepEqual(lines, [
    { at: '2026-01-02T03:04:05.000Z', pid: process.pid, event: 'start', version: '0.2.0' },
    { at: '2026-01-02T03:04:05.125Z', pid: process.pid, tool: 'guide', topic: 'state', ms: 125, in: Buffer.byteLength(JSON.stringify({ topic: 'state' })), out: topic.text.length, ok: true },
    { at: '2026-01-02T03:04:05.375Z', pid: process.pid, tool: 'read_app', app: 'not-there', ms: 125, in: Buffer.byteLength(JSON.stringify({ name: 'not-there' })), out: missing.text.length, ok: false, refused: 'unknown-app' },
  ]);
});

test('a name that does not fit the pattern, an unknown guide topic or example, and an unknown tool are left out of a line', async (t) => {
  const c = await connected(t, { recordCalls: true });
  await c.call('read_app', { name: `Bad/${MARKER}` });
  await c.call('read_app', { name: `${'a'.repeat(41)}` });
  await c.call('guide', { topic: `nope-${MARKER}` });
  await c.call('guide', { example: `nope-${MARKER}` });
  const water = await c.call('guide', { example: 'water' });
  assert.equal(water.isError, false);
  assert.equal((await c.call(`tool-${MARKER}`, { name: 'counter' })).isError, true);
  await c.served.close();
  const text = readFileSync(join(c.folder, CALLS_FILE), 'utf8');
  assert.doesNotMatch(text, new RegExp(MARKER));
  const calls = linesOf(join(c.folder, CALLS_FILE)).slice(1) as unknown as CallRecord[];
  assert.deepEqual(
    calls.map((l) => Object.keys(l)),
    [
      ['at', 'pid', 'tool', 'ms', 'in', 'out', 'ok', 'refused'],
      ['at', 'pid', 'tool', 'ms', 'in', 'out', 'ok', 'refused'],
      ['at', 'pid', 'tool', 'ms', 'in', 'out', 'ok', 'refused'],
      ['at', 'pid', 'tool', 'ms', 'in', 'out', 'ok', 'refused'],
      ['at', 'pid', 'tool', 'example', 'ms', 'in', 'out', 'ok'],
      ['at', 'pid', 'app', 'ms', 'in', 'out', 'ok', 'refused'],
    ],
  );
  assert.deepEqual(calls.map((l) => l.refused), ['bad-name', 'bad-name', 'unknown-topic', 'unknown-example', undefined, 'unknown-tool']);
  assert.equal(calls[4]!.example, 'water');
  assert.equal(calls[5]!.app, 'counter');
  assert.deepEqual(calls.map((l) => l.ok), [false, false, false, false, true, false]);
});

test('no text of a definition, an intent, a patch, a sample or a result reaches the record', async (t) => {
  const c = await connected(t, { recordCalls: true });
  const definition = counter({ meta: { name: `Counter ${MARKER}`, description: MARKER } });
  const answers: { text: string; isError: boolean }[] = [];
  answers.push(await c.call('create_app', { name: 'counter', definition, intent: `Count ${MARKER}` }));
  assert.equal(answers[0]!.isError, false, answers[0]!.text);
  answers.push(await c.call('create_app', { name: 'other', definition: { ...broken(), meta: { name: MARKER, description: MARKER } }, intent: MARKER }));
  assert.equal(answers[1]!.isError, true);
  answers.push(await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: `Now ${MARKER}` }], intent: `Again ${MARKER}`, sample: { s: MARKER } }));
  assert.equal(answers[2]!.isError, false, answers[2]!.text);
  answers.push(await c.call('read_app', { name: 'counter' }));
  answers.push(await c.call('look_at_app', { name: 'counter', acts: [{ set: MARKER, value: MARKER }] }));
  // The answers hold the words; the record does not.
  for (const a of [answers[0]!, answers[3]!, answers[4]!]) assert.match(a.text, new RegExp(MARKER));
  await c.served.close();
  const text = readFileSync(join(c.folder, CALLS_FILE), 'utf8');
  assert.doesNotMatch(text, new RegExp(MARKER));
  assert.doesNotMatch(text, /http:/);
  const calls = linesOf(join(c.folder, CALLS_FILE)).slice(1);
  assert.deepEqual(calls.map((l) => [l['tool'], l['app']]), [
    ['create_app', 'counter'],
    ['create_app', 'other'],
    ['change_app', 'counter'],
    ['read_app', 'counter'],
    ['look_at_app', 'counter'],
  ]);
  assert.deepEqual(calls.map((l) => l['ok']), answers.map((a) => !a.isError));
  assert.deepEqual(calls.map((l) => l['out']), answers.map((a) => a.text.length));
  for (const l of calls) assert.ok(typeof l['in'] === 'number' && l['in'] > 0 && typeof l['ms'] === 'number', JSON.stringify(l));
});

test('a refused create, a refused change and accepted ones: a refused line carries the code of the refusal and, for checks that failed, how many diagnostics of each code; an accepted one neither, and no line holds the draft', async (t) => {
  const c = await connected(t, { recordCalls: true });
  const definition = counter({ meta: { name: `Counter ${MARKER}`, description: MARKER } });
  const answers: { text: string; isError: boolean }[] = [];
  answers.push(await c.call('create_app', { name: 'counter', definition, intent: `Count ${MARKER}` }));
  // Checks that fail, in a definition that holds the person's words.
  answers.push(await c.call('create_app', { name: 'other', definition: { ...broken(), meta: { name: MARKER, description: MARKER } }, intent: MARKER }));
  answers.push(await c.call('create_app', { name: 'counter', definition, intent: MARKER }));
  // Three codes of diagnostic, one of them more than once, from values that hold the person's words.
  const failing = [
    { op: 'add', path: '/actions/add/confirm', value: `yes ${MARKER}` },
    { op: 'add', path: '/state/count/type', value: MARKER },
    { op: 'add', path: '/surfaces/visual/start', value: MARKER },
  ];
  answers.push(await c.call('change_app', { name: 'counter', patch: failing, intent: MARKER }));
  answers.push(await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: `/${MARKER}/here`, value: MARKER }], intent: MARKER }));
  answers.push(await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: `Now ${MARKER}` }], intent: MARKER }));
  assert.deepEqual(answers.map((a) => a.isError), [false, true, true, true, true, false], answers.map((a) => a.text).join('\n---\n'));
  await c.served.close();
  const text = readFileSync(join(c.folder, CALLS_FILE), 'utf8');
  assert.doesNotMatch(text, new RegExp(MARKER));
  assert.ok(!text.includes(c.root), 'a path reached the record');
  // No pointer, message or quoted value of a diagnostic: only codes and counts.
  assert.doesNotMatch(text, /\/actions|\/state|\/surfaces|yes|confirm"/);
  const calls = (linesOf(join(c.folder, CALLS_FILE)).slice(1) as unknown as CallRecord[]).map(({ tool, app, ok, refused, diagnostics, otherDiagnostics }) => ({ tool, app, ok, refused, diagnostics, otherDiagnostics }));
  assert.deepEqual(calls, [
    { tool: 'create_app', app: 'counter', ok: true, refused: undefined, diagnostics: undefined, otherDiagnostics: undefined },
    { tool: 'create_app', app: 'other', ok: false, refused: 'checks', diagnostics: { 'schema.invalid': 1 }, otherDiagnostics: undefined },
    { tool: 'create_app', app: 'counter', ok: false, refused: 'exists', diagnostics: undefined, otherDiagnostics: undefined },
    { tool: 'change_app', app: 'counter', ok: false, refused: 'checks', diagnostics: { 'schema.invalid': 3, 'type.unresolved': 1, 'view.unknown': 1 }, otherDiagnostics: undefined },
    { tool: 'change_app', app: 'counter', ok: false, refused: 'patch', diagnostics: undefined, otherDiagnostics: undefined },
    { tool: 'change_app', app: 'counter', ok: true, refused: undefined, diagnostics: undefined, otherDiagnostics: undefined },
  ]);
  // The most frequent code comes first.
  assert.deepEqual(Object.keys(calls[3]!.diagnostics!), ['schema.invalid', 'type.unresolved', 'view.unknown']);
});

test('the diagnostics of a line: at most twenty codes, the most frequent first and then by code; the rest, and anything that is not a plain code, only counted', () => {
  const many = Array.from({ length: 25 }, (_, i) => `code.n${String(i).padStart(2, '0')}`);
  const diagnostics: unknown[] = [];
  many.forEach((code, i) => {
    for (let k = 0; k < (i < 3 ? 3 - i + 1 : 1); k++) diagnostics.push({ code, pointer: `/state/${MARKER}`, message: MARKER });
  });
  // Not plain codes: one with a space and the person's words, a path, a name every object has, one too long, none at all, and two that are not objects.
  diagnostics.push({ code: `bad ${MARKER}` }, { code: '/state/x' }, { code: '__proto__' }, { code: 'x'.repeat(65) }, { pointer: '/a' }, 'schema.invalid', null);
  const line = callRecord({ tool: 'create_app', args: { name: 'counter' }, arrived: 0, ended: 1, result: { content: [], isError: true }, refusal: { code: 'checks', diagnostics }, tools: ['create_app'], topics: () => [], examples: () => [] });
  assert.equal(line.refused, 'checks');
  const named = Object.entries(line.diagnostics!);
  assert.equal(named.length, MAX_DIAGNOSTIC_CODES);
  assert.deepEqual(named.slice(0, 4), [['code.n00', 4], ['code.n01', 3], ['code.n02', 2], ['code.n03', 1]]);
  assert.deepEqual(named.at(-1), ['code.n19', 1]);
  // Five codes past the twentieth, and seven that are not plain codes.
  assert.equal(line.otherDiagnostics, 5 + 7);
  assert.doesNotMatch(JSON.stringify(line), new RegExp(`${MARKER}|/state|__proto__`));
  assert.equal(Object.getPrototypeOf(line.diagnostics), Object.prototype);
  // A code that is not a plain word is not written, and neither are diagnostics without it; an accepted call has neither.
  const odd = callRecord({ tool: 'create_app', args: {}, arrived: 0, ended: 1, result: { content: [], isError: true }, refusal: { code: `checks ${MARKER}`, diagnostics }, tools: ['create_app'], topics: () => [], examples: () => [] });
  assert.deepEqual(Object.keys(odd), ['at', 'pid', 'tool', 'ms', 'in', 'out', 'ok']);
  const fine = callRecord({ tool: 'create_app', args: {}, arrived: 0, ended: 1, result: { content: [] }, refusal: { code: 'checks', diagnostics }, tools: ['create_app'], topics: () => [], examples: () => [] });
  assert.deepEqual(Object.keys(fine), ['at', 'pid', 'tool', 'ms', 'in', 'out', 'ok']);
});

test('past its bound the record is moved aside and begun again, the two hold the latest lines, and list_apps never lists them', async (t) => {
  const bound = 400;
  const c = await connected(t, { recordCalls: true, maxCallsFileBytes: bound, clock: steppingClock() });
  const calls = 30;
  for (let i = 0; i < calls; i++) assert.equal((await c.call('list_apps')).text, 'There are no apps yet. create_app makes one.');
  // The files are there, and still not apps.
  assert.deepEqual(await c.served.drafts.listDrafts(), []);
  await c.served.close();
  const current = join(c.folder, CALLS_FILE);
  const kept = join(c.folder, KEPT_CALLS_FILE);
  assert.deepEqual(listing(c.folder), [KEPT_CALLS_FILE, CALLS_FILE].sort());
  const longest = Math.max(...[...linesOf(current), ...linesOf(kept)].map((l) => JSON.stringify(l).length + 1));
  for (const path of [current, kept]) {
    assert.ok(statSync(path).size <= bound + longest, `${path} is ${statSync(path).size} bytes`);
    assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  // The kept lines and the current ones are one unbroken run that ends at the last call; older ones were dropped.
  const run = [...linesOf(kept), ...linesOf(current)];
  assert.ok(run.length < calls, 'nothing was dropped at the bound');
  const times = run.map((l) => Date.parse(l['at'] as string));
  for (let i = 1; i < times.length; i++) assert.equal(times[i]! - times[i - 1]!, 250);
  assert.equal(times[times.length - 1], START + 125 + (calls - 1) * 250);
  assert.deepEqual(await c.served.drafts.names(), []);
});

test('a drafts folder that cannot be written, or a record that is not a file, still lets every call be answered', async (t) => {
  const { root } = tempRoot(t);
  const drafts = join(root, 'locked');
  mkdirSync(drafts, { mode: 0o700 });
  chmodSync(drafts, 0o500);
  try {
    const c = await connected(t, { drafts, recordCalls: true });
    assert.equal((await c.call('list_apps')).text, 'There are no apps yet. create_app makes one.');
    assert.equal((await c.call('guide', { topic: 'state' })).isError, false);
    assert.match((await c.call('read_app', { name: 'counter' })).text, /There is no app named "counter"/);
    await c.served.close();
    if (process.getuid?.() !== 0) assert.equal(existsSync(join(drafts, CALLS_FILE)), false);
  } finally {
    chmodSync(drafts, 0o700);
  }

  // A folder, and a named pipe nobody reads, in the record's place: neither is written, and nothing waits on them.
  const withFolder = join(root, 'with-folder');
  mkdirSync(join(withFolder, CALLS_FILE), { recursive: true, mode: 0o700 });
  const c = await connected(t, { drafts: withFolder, recordCalls: true });
  assert.equal((await c.call('list_apps')).isError, false);
  await c.served.close();
  assert.deepEqual(listing(join(withFolder, CALLS_FILE)), []);
  if (process.platform !== 'win32') {
    const withPipe = join(root, 'with-pipe');
    mkdirSync(withPipe, { mode: 0o700 });
    execFileSync('mkfifo', [join(withPipe, CALLS_FILE)]);
    const other = await connected(t, { drafts: withPipe, recordCalls: true });
    for (let i = 0; i < 5; i++) assert.equal((await other.call('list_apps')).isError, false);
    await other.served.close();
    assert.equal(statSync(join(withPipe, CALLS_FILE)).isFIFO(), true);
  }
});

test('two servers on one drafts folder give whole lines', async (t) => {
  const { drafts } = tempRoot(t);
  const clients = await Promise.all(
    [0, 1].map(async () => {
      const served = await createAuthoringServer({ drafts, recordCalls: true });
      const client = new Client({ name: 'two', version: '1.0.0' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(a), served.server.connect(b)]);
      t.after(() => served.close());
      return { served, client };
    }),
  );
  const each = 60;
  // A topic makes a long answer; the lines from both servers are written while the others are.
  await Promise.all(clients.flatMap(({ client }) => Array.from({ length: each }, (_, i) => client.callTool({ name: i % 2 === 0 ? 'list_apps' : 'guide', arguments: i % 2 === 0 ? {} : { topic: 'state' } }))));
  await Promise.all(clients.map(({ served }) => served.close()));
  const lines = linesOf(join(clients[0]!.served.drafts.folder, CALLS_FILE));
  assert.equal(lines.filter((l) => l['event'] === 'start').length, 2);
  assert.equal(lines.filter((l) => l['tool'] === 'list_apps').length, each);
  assert.equal(lines.filter((l) => l['tool'] === 'guide' && l['topic'] === 'state').length, each);
});

test('a server that closes while writing the record is slow, as on a busy computer, waits until its last lines are written', async (t) => {
  // Each line takes a second and a half to reach the file, so the two lines here take three seconds.
  const proto = CallJournal.prototype as unknown as { append(text: string): Promise<void> };
  const append = proto.append;
  proto.append = async function (this: unknown, text: string): Promise<void> {
    await new Promise((r) => setTimeout(r, 1500));
    return append.call(this, text);
  };
  try {
    const c = await connected(t, { recordCalls: true });
    assert.equal((await c.call('list_apps', {})).isError, false);
    await c.served.close();
    const lines = linesOf(join(c.folder, CALLS_FILE));
    assert.deepEqual(lines.map((l) => l['event'] ?? l['tool']), ['start', 'list_apps']);
  } finally {
    proto.append = append;
  }
});

test('served over standard input and output the record is kept, and recordCalls: false turns it off', async (t) => {
  for (const recordCalls of [undefined, false]) {
    const { drafts } = tempRoot(t);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const served = await serveAuthoringStdio({ drafts, stdin, stdout, ...(recordCalls === undefined ? {} : { recordCalls }) });
    let out = '';
    stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'pipe', version: '1' } } })}\n`);
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_apps', arguments: {} } })}\n`);
    for (let i = 0; i < 500 && !out.includes('"id":2'); i++) await new Promise((r) => setTimeout(r, 10));
    assert.match(out, /There are no apps yet/);
    stdin.end();
    await served.closed;
    await served.close();
    const lines = linesOf(join(drafts, CALLS_FILE));
    if (recordCalls === false) assert.deepEqual(listing(drafts), []);
    else assert.deepEqual(lines.map((l) => l['event'] ?? l['tool']), ['start', 'list_apps']);
  }
});
