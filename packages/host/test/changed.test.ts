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
  const requests = reask['requests'] as { name: string; part: string[]; changed?: boolean }[];
  assert.deepEqual(requests.map(keyOf), ['weather'], 'only the changed request is asked');
  assert.equal(requests[0]!.changed, true, 'the page is told the request changed');
  await again.answer(reask['id'], { weather: false });
  const ready = await second.ready;
  assert.equal(ready.ok, false);
  await again.waitFor(() => again.status?.['state'] === 'failed');
  assert.match(String(again.status?.['message']), /weather/);
});

test('terminal approval asks again for a changed request and needs the word allow, whatever its sensitivity', async (t) => {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const path = writeApp(dir, withWeb());
  await approveFirst(path, data);

  // Both the web service and the code module's limits change.
  writeApp(dir, withWeb('https://weather.example.org', 1000));
  const declined = await review(path, data, ['yes', 'yes']);
  const line = 'This replaces a permission you gave before: what the app asks for has changed.';
  assert.equal(declined.printed.split('\n').filter((l) => l.trim() === line).length, 2, 'both changed requests say so');
  assert.equal(declined.result.ok, false, 'the required web request was declined');
  assert.deepEqual(declined.result.granted, ['tellMe'], 'the unchanged grant still counts; the replaced ones do not');
  assert.deepEqual(declined.result.declined.sort(), ['spinning', 'weather']);
  assert.deepEqual(declined.result.missing, []);

  const allowed = await review(path, data, ['allow', 'allow']);
  assert.equal(allowed.result.ok, true);
  assert.deepEqual(allowed.result.granted.sort(), ['spinning', 'tellMe', 'weather']);
  assert.deepEqual(allowed.result.declined, []);
  assert.doesNotMatch(allowed.printed, /This replaces/, 'once declined and asked again, a request is new rather than changed');
});

test('a changed request declined in the terminal leaves the lists right when the app still opens', async (t) => {
  const dir = tempDir(t);
  const data = join(dir, 'data');
  const path = writeApp(dir, withWeb());
  await approveFirst(path, data);
  // Only the optional code module changes.
  writeApp(dir, withWeb('https://api.example.com', 900));
  const { result, printed } = await review(path, data, ['y']);
  assert.match(printed, /This replaces a permission you gave before/);
  assert.equal(result.ok, true);
  assert.deepEqual(result.granted.sort(), ['tellMe', 'weather']);
  assert.deepEqual(result.declined, ['spinning']);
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

test('a confirmation that times out is withdrawn from the page', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { confirmMs: 300 } });
  t.after(() => running.close());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const ask = await page.nextRequest('approve');
  await page.answer(ask['id'], {});
  await page.ready();
  const { byId } = await import('./helpers.ts');
  const pressed = page.session!.event(byId(page.tree(), 'reset').key, 'press', {});
  const confirm = await page.nextRequest('confirm');
  await page.waitFor(() => page.host.some((m: HostMessage) => m.type === 'withdrawn' && m['id'] === confirm['id']), 5000, 'the withdrawal');
  assert.equal((await pressed).ok, false);
  assert.equal(await page.answer(confirm['id'], true), 409, 'an answer after the withdrawal is not read');
});
