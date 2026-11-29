import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { HostError, approveInTerminal, runApp, serveAgentStdio } from '../src/index.ts';
import { HeadlessPage, counterDefinition, tempDir, writeApp } from './helpers.ts';
import type { HostMessage } from './helpers.ts';

/** The counter with a required web service, at `origin`, and the spinning module with time limit `timeMs`. */
function withWeb(origin = 'https://api.example.com', timeMs = 1500): Record<string, unknown> {
  const def = counterDefinition();
  (def['capabilities'] as Record<string, unknown>)['web'] = { contract: 'core:http', description: 'A weather service.', config: { origin } };
  (def['grants'] as Record<string, unknown>)['weather'] = { capability: 'web', scopes: ['http.read'], reason: 'Reads the weather.' };
  (def['code'] as Record<string, Record<string, unknown>>)['spin']!['limits'] = { timeMs };
  return def;
}

function keyOf(r: { name: string; part: string[] }): string {
  return [...r.part, r.name].join('.');
}

async function review(definition: string, data: string, answers: string[]): Promise<{ result: Awaited<ReturnType<typeof approveInTerminal>>; printed: string }> {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (c: Buffer) => chunks.push(c));
  input.end(answers.map((a) => `${a}\n`).join(''));
  const result = await approveInTerminal({ definition, data, input, output });
  return { result, printed: Buffer.concat(chunks).toString('utf8') };
}

async function approveFirst(definition: string, data: string): Promise<void> {
  const r = await approveInTerminal({ definition, data, approveAll: true, output: new PassThrough() });
  assert.equal(r.ok, true);
}

test('a changed definition is asked again in the page, and declining a required request fails the load', async (t) => {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const path = writeApp(dir, withWeb());
  const first = await runApp({ definition: path, data });
  const page = await HeadlessPage.open(first.url);
  const ask = await page.nextRequest('approve');
  const answer: Record<string, unknown> = {};
  for (const r of ask['requests'] as { name: string; part: string[] }[]) answer[keyOf(r)] = {};
  await page.answer(ask['id'], answer);
  assert.deepEqual(await first.ready, { ok: true });
  page.close();
  await first.close();

  // The service the app reads moves to another origin.
  writeApp(dir, withWeb('https://weather.example.org'));
  const second = await runApp({ definition: path, data });
  t.after(() => second.close());
  const again = await HeadlessPage.open(second.url);
  t.after(() => again.close());
  const reask = await again.nextRequest('approve');
  const requests = reask['requests'] as { name: string; part: string[]; replaces?: boolean; changes?: string[]; origin?: string }[];
  assert.deepEqual(requests.map(keyOf), ['weather'], 'only the changed request is asked');
  // What changed and where data goes reach the page as the runtime gave them.
  assert.equal(requests[0]!.replaces, true);
  assert.deepEqual(requests[0]!.changes, ['origin', 'config']);
  assert.equal(requests[0]!.origin, 'https://weather.example.org');
  await again.answer(reask['id'], { weather: false });
  const ready = await second.ready;
  assert.equal(ready.ok, false);
  const status = await again.state(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['weather']);
});

test('terminal approval asks again for a changed request, says what changed and needs the word allow', async (t) => {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const path = writeApp(dir, withWeb());
  await approveFirst(path, data);

  // Both the web service and the code module's limits change.
  writeApp(dir, withWeb('https://weather.example.org', 1000));
  const declined = await review(path, data, ['yes']);
  assert.match(declined.printed, /Look closer: It goes to a different place, and more;/);
  // The changed module is given again without asking: nobody is asked for code.
  assert.doesNotMatch(declined.printed, /Its code changed/);
  assert.equal(declined.result.ok, false, 'the required web request was not allowed');
  assert.deepEqual(declined.result.granted.sort(), ['spinning', 'tellMe'], 'the unchanged grant still counts, and the changed code is given again; the replaced web grant does not');
  assert.deepEqual(declined.result.declined, ['weather']);
  assert.deepEqual(declined.result.missing, []);

  const allowed = await review(path, data, ['allow']);
  assert.equal(allowed.result.ok, true);
  assert.deepEqual(allowed.result.granted.sort(), ['spinning', 'tellMe', 'weather']);
  assert.deepEqual(allowed.result.declined, []);
});

test('a changed optional request left unanswered in the terminal leaves the lists right when the app still opens', async (t) => {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const path = writeApp(dir, withWeb());
  await approveFirst(path, data);
  // Only the optional notification request changes.
  const changed = withWeb();
  (changed['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['reason'] = 'Tells you when the count is reset, and why.';
  writeApp(dir, changed);
  const { result, printed } = await review(path, data, ['no']);
  assert.match(printed, /Tells you when the count is reset, and why/);
  assert.equal(result.ok, true);
  assert.deepEqual(result.granted.sort(), ['spinning', 'weather']);
  assert.deepEqual(result.declined, ['tellMe']);
});

test('a changed code module is given again in the terminal without a question', async (t) => {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const path = writeApp(dir, withWeb());
  await approveFirst(path, data);
  writeApp(dir, withWeb('https://api.example.com', 900));
  const { result, printed } = await review(path, data, ['no']);
  assert.match(printed, /Nothing new to review/);
  assert.equal(result.ok, true);
  assert.deepEqual(result.granted.sort(), ['spinning', 'tellMe', 'weather']);
  assert.deepEqual(result.declined, []);
});

test('the agent alone is refused for a changed request, which it names', async (t) => {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const path = writeApp(dir, withWeb());
  await approveFirst(path, data);
  writeApp(dir, withWeb('https://weather.example.org'));
  const err = await serveAgentStdio({ definition: path, data, stdin: new PassThrough(), stdout: new PassThrough() }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.approval');
  assert.match(err.message, /weather/);
  assert.match(err.message, /has changed since it was approved/);
});

test('a permission review that times out is withdrawn from the page, and a late answer is not read', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, withWeb()), data: join(dir, 'data'), timeouts: { approvalMs: 300 } });
  t.after(() => running.close());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const ask = await page.nextRequest('approve');
  await page.waitFor(() => page.host.some((m: HostMessage) => m.type === 'withdrawn' && m['id'] === ask['id']), 5000, 'the withdrawal');
  assert.equal((await running.ready).ok, false);
  assert.equal(await page.answer(ask['id'], { weather: {} }), 409, 'an answer after the withdrawal is not read');
});
