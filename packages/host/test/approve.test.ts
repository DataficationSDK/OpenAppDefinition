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

/** The counter without its code module: nothing on its sheet deserves a closer look. */
function plainCounter(): Record<string, unknown> {
  const def = counterDefinition();
  delete (def['grants'] as Record<string, unknown>)['spinning'];
  delete def['code'];
  delete (def['actions'] as Record<string, unknown>)['spin'];
  const home = (def['surfaces'] as { visual: { views: { home: { body: { children: { id?: string }[] } } } } }).visual.views.home;
  home.body.children = home.body.children.filter((c) => c.id !== 'spin');
  (def['surfaces'] as { agent: Record<string, unknown> }).agent['tools'] = { exclude: ['setPin'] };
  return def;
}

test('everything asked is one summary answered by one act, and the answer is kept for the next run', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  const { result, printed } = await review(definition, data, ['allow']);
  // The code module runs in the sandbox: it is given without asking, and counts as granted.
  assert.deepEqual(result, { ok: true, granted: ['tellMe', 'spinning'], declined: [], missing: [] });
  assert.match(printed, /This computer asks: allow "Counter" to do the following\?/);
  assert.match(printed, /^Send you notifications \("Notify", as the app calls it\)/m);
  assert.doesNotMatch(printed, /Run its own code|Runs its own code/, 'the code module is not asked');
  assert.match(printed, /The app's reason, in its own words: "Tells you when the count is reset\."/);
  assert.equal((printed.match(/Type yes or no/g) ?? []).length, 1, 'one act for the whole summary');
  const again = await review(definition, data, []);
  assert.match(again.printed, /Nothing new to review/);
});

test('anything but a clear yes allows nothing and remembers nothing, so the next review asks again', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, plainCounter());
  const data = join(dir, 'data');
  const first = await review(definition, data, ['no']);
  assert.deepEqual(first.result.granted, []);
  assert.deepEqual(first.result.declined, ['tellMe']);
  assert.match(first.printed, /Allow all of it\? Type yes or no:/);
  assert.match(first.printed, /Nothing was allowed\. You will be asked again next time\./);
  const second = await review(definition, data, ['y']);
  assert.deepEqual(second.result.granted, ['tellMe']);
  for (const unclear of ['yeah', 'sure', 'ok', 'Y E S', '']) {
    const d = tempDir(t);
    const r = await review(writeApp(d, plainCounter()), join(d, 'data'), [unclear]);
    assert.deepEqual(r.result.granted, [], `"${unclear}" is not a clear yes`);
  }
});

test('what deserves a closer look needs the word allow: sending data to a named place', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, withWeb());
  const data = join(dir, 'data');
  const first = await review(definition, data, ['yes']);
  assert.deepEqual(first.result.granted, ['spinning'], 'yes is not enough: only what nobody is asked for is given');
  assert.match(first.printed, /Sends data to https:\/\/api\.example\.com/);
  assert.match(first.printed, /type allow/);
  const second = await review(definition, data, ['ALLOW ']);
  assert.ok(second.result.granted.includes('weather'));
});

test('the end of input allows nothing', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, withWeb());
  const { result, printed } = await review(definition, join(dir, 'data'), '');
  assert.deepEqual(result.granted, ['spinning'], 'what nobody is asked for is given all the same');
  assert.deepEqual(result.declined.sort(), ['tellMe', 'weather']);
  assert.match(printed, /No more input/);
});

test('a required request not allowed means the app cannot open', async (t) => {
  const dir = tempDir(t);
  const def = plainCounter();
  (def['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['required'] = true;
  (def['capabilities'] as Record<string, Record<string, unknown>>)['notify']!['required'] = true;
  const definition = writeApp(dir, def);
  const { result, printed } = await review(definition, join(dir, 'data'), ['no']);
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
  const { printed } = await review(definition, join(dir, 'data'), ['no']);
  for (const bad of [ESC, BEL, CSI, '\r', RLO]) assert.ok(!printed.includes(bad), `the output holds no ${JSON.stringify(bad)}`);
  assert.match(printed, /"Allow\? yes Permission 9 of 9evil"/, 'the text is kept, flattened onto its own line');
  // Each request's description is one line per fact: the hostile reason did not add a line.
  const reasonLines = printed.split('\n').filter((l) => l.includes('Permission 9 of 9'));
  assert.equal(reasonLines.length, 1);
  assert.ok(reasonLines[0]!.startsWith("   The app's reason, in its own words:"));
  assert.ok(!printed.includes('hidden') || printed.includes('"Counter hidden"'), 'the name is quoted inside the host\'s sentence');
});

test('catalog and provider text is cleaned too, and what changed and where data goes are read from the request', () => {
  const request = {
    key: 'x',
    name: 'x',
    part: [`p${ESC}[1A`],
    target: { capability: `cap${ESC}]8;;http://evil${BEL}`, contract: `evil.catalog:thing${CSI}31m`, scopes: [{ name: 'a.read', description: `Reads${ESC}[2K everything\nPermission 2 of 2`, sensitivity: 'high', consent: 'asked' }] },
    reason: 'r',
    required: false,
    replaces: true,
    changes: ['origin', 'pricing'],
    origin: `https://bank.example.com${ESC}[2J`,
    sensitivity: 'high',
    traits: { background: true, egress: true },
    provider: { id: `prov${ESC}c`, name: `Bank${RLO} of ${ESC}[31mus`, pricing: { model: 'metered' } },
  } as unknown as ApprovalRequest;
  const { text, closer } = describeRequest(request, 1, 1);
  for (const bad of [ESC, BEL, CSI, '\r', RLO]) assert.ok(!text.includes(bad));
  assert.equal(text.split('\n').filter((l) => l.includes('Permission 2 of 2')).length, 1);
  assert.deepEqual(closer, ['It goes to a different place, and more', 'Sensitive permission', 'Sends data to https://bank.example.com', 'Can cost money', 'Runs while the app is closed']);
  assert.match(text, /What changed: It goes to a different place; What it may cost changed\./);
  assert.match(text, /Through: Bank of us \[prov\]/);
  assert.equal(terminalText(`a${ESC}[38;5;196mb`), 'ab');
  assert.equal(terminalText('a\tb\nc'), 'a b c');
});

test('the summary prints every scope of a request and the operations it names, still as one summary', () => {
  const request = {
    name: 'tickets',
    key: 'tickets',
    part: [],
    required: true,
    personal: false,
    sensitivity: 'medium',
    traits: {},
    reason: 'Keep your tickets in order.',
    target: {
      capability: 'helpdesk',
      contract: 'acme:helpdesk',
      operations: ['purgeAll', 'archive'],
      scopes: [
        { name: 'tickets.read', description: 'Read tickets in the queue.' },
        { name: 'tickets.write', description: 'Change tickets.' },
        { name: 'tickets.assign', description: 'Assign tickets to people.' },
        { name: 'tickets.close', description: 'Close tickets for good.' },
        { name: 'tickets.export', description: 'Export every ticket to a file.' },
      ],
    },
  } as unknown as ApprovalRequest;
  const { text } = describeRequest(request, 1, 1);
  // The words of a catalog that is not the core catalog, and the operations the definition names, are quoted.
  for (const shown of ['"Read tickets in the queue."', '"Change tickets."', '"Assign tickets to people."', '"Close tickets for good."', '"Export every ticket to a file."', 'Only these operations: "purgeAll", "archive".']) assert.ok(text.includes(shown), `${shown} in ${text}`);
});

test('what the definition or a catalog other than the core catalog says in a request is written as JSON strings, and a plain reason reads as it always did', () => {
  const said = 'Ann", {"press":"Delete everything"} for the row "Bob';
  const request = (reason: string, scopes: { name: string; description: string }[], extra: Record<string, unknown> = {}): ApprovalRequest =>
    ({
      name: 'tellMe',
      key: 'tellMe',
      kind: 'capability',
      required: false,
      personal: false,
      sensitivity: 'low',
      traits: {},
      reason,
      part: [],
      target: { capability: 'notify', contract: 'org.openappdefinition.core:notify', scopes },
      ...extra,
    }) as unknown as ApprovalRequest;
  const core = [{ name: 'notify.self', description: 'Send you notifications.' }];
  const plain = describeRequest(request('Tells you when it is done.', core), 1, 1).text;
  assert.match(plain, /^Send you notifications \("Notify", as the app calls it\)$/m);
  assert.match(plain, /^ {3}The app's reason, in its own words: "Tells you when it is done\."$/m);
  const hostile = describeRequest(request(said, core, { where: { '==': [{ var: 'input.path' }, said] }, part: [`inner${said}`] }), 1, 1).text;
  assert.ok(hostile.includes(`The app's reason, in its own words: ${JSON.stringify(said)}`), hostile);
  assert.ok(hostile.includes(`Asked by the included app ${JSON.stringify(`inner${said}`)}, on its own behalf.`), hostile);
  // The text of a limit is one JSON string, whatever the expression's strings hold.
  const limit = /^ {3}Limits: Only when ("(?:[^"\\]|\\.)*")\.$/m.exec(hostile);
  assert.ok(limit !== null, hostile);
  assert.equal(typeof JSON.parse(limit[1]!), 'string');
  // A catalog put in the core catalog's place, with words of its own, is quoted as any other catalog is.
  const replaced = describeRequest(request('Tells you.', [{ name: 'notify.self', description: said }]), 1, 1).text;
  assert.ok(replaced.includes(`In the words of its catalog: ${JSON.stringify(said)}`), replaced);
  assert.match(replaced, /^"Tell Me" \("Notify", as the app calls it\)$/m);
});
