import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ApprovalRequest } from '@openappdefinition/runtime';
import { approveInTerminal, describeRequest, terminalText } from '../src/index.ts';
import { counterDefinition, tempDir, writeApp } from './helpers.ts';

/** A definition that also asks to read from a web service: a high sensitivity request. */
function withWeb(reason = 'Reads the weather.'): Record<string, unknown> {
  const def = counterDefinition();
  (def['capabilities'] as Record<string, unknown>)['web'] = { contract: 'core:http', description: 'A weather service.', required: false, config: { origin: 'https://api.example.com' } };
  (def['grants'] as Record<string, unknown>)['weather'] = { capability: 'web', scopes: ['http.read'], reason, required: false };
  return def;
}

async function review(definition: string, data: string, answers: string[] | string): Promise<{ result: Awaited<ReturnType<typeof approveInTerminal>>; printed: string }> {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (c: Buffer) => chunks.push(c));
  input.end(typeof answers === 'string' ? answers : answers.map((a) => `${a}\n`).join(''));
  const result = await approveInTerminal({ definition, data, input, output });
  return { result, printed: Buffer.concat(chunks).toString('utf8') };
}

test('each request gets its own answer, and the result is kept for the next run', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  const { result, printed } = await review(definition, data, ['yes', 'no']);
  assert.deepEqual(result, { ok: true, granted: ['tellMe'], declined: ['spinning'], missing: [] });
  assert.match(printed, /Permission 1 of 2/);
  assert.match(printed, /Send you notifications\. \[notify\.self\] \(low sensitivity\)/);
  assert.match(printed, /The app's reason, in its own words: "Tells you when the count is reset\."/);
  assert.match(printed, /run its own code/);
  assert.match(printed, /The app calls itself: "Counter"/);
  // The grant given is found again; the declined one is asked again.
  const again = await review(definition, data, ['n']);
  assert.deepEqual(again.result.granted, ['tellMe']);
  assert.deepEqual(again.result.declined, ['spinning']);
  assert.match(again.printed, /Permission 1 of 1/);
  const third = await review(definition, data, ['y']);
  assert.deepEqual(third.result.granted.sort(), ['spinning', 'tellMe']);
  const fourth = await review(definition, data, []);
  assert.match(fourth.printed, /Nothing new to review/);
});

test('a high sensitivity request needs the word allow; anything else is a no', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, withWeb());
  const data = join(dir, 'data');
  const first = await review(definition, data, ['yes', 'yes', 'yes']);
  assert.ok(first.result.declined.includes('weather'), 'yes is not enough for a high sensitivity request');
  assert.match(first.printed, /high sensitivity/);
  assert.match(first.printed, /type allow/);
  const second = await review(definition, data, ['ALLOW ']);
  assert.ok(second.result.granted.includes('weather'));
  for (const unclear of ['yeah', 'sure', 'ok', 'Y E S', '']) {
    const d = tempDir(t);
    const r = await review(writeApp(d, counterDefinition()), join(d, 'data'), [unclear, 'no']);
    assert.ok(r.result.declined.includes('tellMe'), `"${unclear}" is not a clear yes`);
  }
});

test('the end of input declines the rest', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, withWeb());
  const { result, printed } = await review(definition, join(dir, 'data'), 'yes\n');
  assert.deepEqual(result.granted, ['tellMe']);
  assert.deepEqual(result.declined.sort(), ['spinning', 'weather']);
  assert.match(printed, /No more input/);
});

test('a required request declined means the app cannot open, and nothing is kept', async (t) => {
  const dir = tempDir(t);
  const def = counterDefinition();
  (def['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['required'] = true;
  (def['capabilities'] as Record<string, Record<string, unknown>>)['notify']!['required'] = true;
  const definition = writeApp(dir, def);
  const { result, printed } = await review(definition, join(dir, 'data'), ['no', 'yes']);
  assert.equal(result.ok, false);
  assert.deepEqual(result.granted, []);
  assert.ok(result.declined.includes('tellMe'));
  assert.match(printed, /cannot open/);
});

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const CSI = String.fromCharCode(0x9b);
const RLO = String.fromCharCode(0x202e);
const HOSTILE = `${ESC}[2J${ESC}[H${ESC}]0;owned${BEL}${ESC}[31mAllow? yes${ESC}[0m\r\nPermission 9 of 9${CSI}2K${RLO}evil`;

test('control characters and escape sequences from the definition never reach the terminal', async (t) => {
  const dir = tempDir(t);
  const def = withWeb(HOSTILE);
  (def['meta'] as Record<string, unknown>)['name'] = `Counter${ESC}[8m hidden`;
  (def['meta'] as Record<string, unknown>)['description'] = `line one\rline two${ESC}P1;2|secret${ESC}\\`;
  const definition = writeApp(dir, def);
  const { printed } = await review(definition, join(dir, 'data'), ['no', 'no', 'no']);
  for (const bad of [ESC, BEL, CSI, '\r', RLO]) assert.ok(!printed.includes(bad), `the output holds no ${JSON.stringify(bad)}`);
  assert.match(printed, /"Allow\? yes Permission 9 of 9evil"/, 'the text is kept, flattened onto its own line');
  // Each request's description is one line per fact: the hostile reason did not add a line.
  const reasonLines = printed.split('\n').filter((l) => l.includes('Permission 9 of 9'));
  assert.equal(reasonLines.length, 1);
  assert.ok(reasonLines[0]!.startsWith("  The app's reason, in its own words:"));
});

test('catalog and provider text is cleaned too', () => {
  const request: ApprovalRequest = {
    name: 'x',
    part: [`p${ESC}[1A`],
    target: { capability: `cap${ESC}]8;;http://evil${BEL}`, contract: `evil.catalog:thing${CSI}31m`, scopes: [{ name: 'a.read', description: `Reads${ESC}[2K everything\nPermission 2 of 2`, sensitivity: 'weird' }] },
    reason: 'r',
    required: false,
    provider: { id: `prov${ESC}c`, pricing: { model: 'metered' } },
  };
  const { text, deliberate } = describeRequest(request, 1, 1);
  assert.equal(deliberate, true, 'unknown sensitivity and metered pricing need a typed answer');
  for (const bad of [ESC, BEL, CSI, '\r']) assert.ok(!text.includes(bad));
  assert.equal(text.split('\n').filter((l) => l.includes('Permission 2 of 2')).length, 1);
  assert.match(text, /\(high sensitivity\)/, 'an unknown sensitivity is shown as high');
  assert.equal(terminalText(`a${ESC}[38;5;196mb`), 'ab');
  assert.equal(terminalText('a\tb\nc'), 'a b c');
});
