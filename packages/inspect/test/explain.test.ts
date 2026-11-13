import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Definition } from '@openappdefinition/core';
import { agentManifest, explain, renderExplanation } from '../src/index.ts';
import type { Explanation, Line, Segment } from '../src/index.ts';
import { goldenSubjects, linkDefinition, readDefinition, repo } from './load.ts';

const kitchenSink = join(repo, 'conformance/0.1/semantic/valid/kitchen-sink.oad.json');
const tripSavings = join(repo, 'examples/trip-savings/trip-savings.oad.json');

function segments(explanation: Explanation): Segment[] {
  const out: Segment[] = [...explanation.name];
  const lines = (ls: Line[]): void => {
    for (const l of ls) {
      out.push(...l.text);
      if (l.children !== undefined) lines(l.children);
    }
  };
  lines(explanation.summary);
  for (const s of explanation.sections) {
    lines(s.intro);
    for (const e of s.entries) {
      out.push(...e.title, ...(e.description ?? []));
      lines(e.lines);
    }
  }
  return out;
}

test('the explanation has its sections in a fixed order', async () => {
  const explanation = explain(await linkDefinition(readDefinition(kitchenSink)));
  assert.deepEqual(explanation.sections.map((s) => s.id), ['state', 'actions', 'rules', 'flows', 'capabilities', 'permissions', 'code', 'surfaces', 'parts', 'network', 'roles']);
  assert.ok(explanation.summary.length > 5);
});

test('every entry carries a pointer that exists in the definition', async () => {
  const def = readDefinition(kitchenSink);
  const explanation = explain(await linkDefinition(def));
  const resolve = (pointer: string): unknown => {
    let cur: unknown = def;
    for (const token of pointer.split('/').slice(1).map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'))) {
      if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, token)) return undefined;
      cur = (cur as Record<string, unknown>)[token];
    }
    return cur;
  };
  for (const section of explanation.sections) {
    for (const entry of section.entries) {
      assert.notEqual(resolve(entry.pointer), undefined, `${section.id}: ${entry.pointer}`);
      const check = (ls: Line[]): void => {
        for (const l of ls) {
          if (l.pointer !== undefined && l.pointer !== '' && l.topic !== 'agent') assert.notEqual(resolve(l.pointer), undefined, `${entry.pointer}: ${l.pointer}`);
          if (l.children !== undefined) check(l.children);
        }
      };
      check(entry.lines);
    }
  }
});

test('author text is kept verbatim and marked as the author’s', async () => {
  const def = readDefinition(tripSavings) as unknown as Record<string, any>;
  const explanation = explain(await linkDefinition(def as unknown as Definition));
  const authored = segments(explanation).filter((s) => s.type === 'author').map((s) => s.text);
  assert.ok(authored.includes(def['meta']['description']));
  assert.ok(authored.includes(def['grants']['readSavingsDeposits']['reason']));
  assert.ok(authored.includes(def['actions']['setGoal']['description']));
  assert.ok(authored.includes(def['state']['goal']['description']));
  const generated = segments(explanation).filter((s) => s.type === 'text').map((s) => s.text).join(' ');
  assert.ok(!generated.includes(def['grants']['readSavingsDeposits']['reason']), 'a reason leaked into generated text');
});

test('identical definitions give byte-identical output, however often they are explained', async () => {
  for (const subject of await goldenSubjects()) {
    const a = await linkDefinition(readDefinition(subject.path));
    const b = await linkDefinition(JSON.parse(JSON.stringify(readDefinition(subject.path))) as Definition);
    assert.equal(renderExplanation(explain(a), 'text'), renderExplanation(explain(b), 'text'), subject.name);
    assert.equal(renderExplanation(explain(a), 'markdown'), renderExplanation(explain(b), 'markdown'), subject.name);
    assert.equal(JSON.stringify(agentManifest(a)), JSON.stringify(agentManifest(b)), subject.name);
    assert.equal(JSON.stringify(explain(a)), JSON.stringify(explain(b)), subject.name);
  }
});

test('output does not depend on locale, time zone or the clock', () => {
  const index = pathToFileURL(join(repo, 'packages/inspect/src/index.ts')).href;
  const load = pathToFileURL(join(repo, 'packages/inspect/test/load.ts')).href;
  const script = `
    const { explain, renderExplanation, agentManifest } = await import(${JSON.stringify(index)});
    const { linkDefinition, readDefinition } = await import(${JSON.stringify(load)});
    const linked = await linkDefinition(readDefinition(${JSON.stringify(tripSavings)}));
    process.stdout.write(renderExplanation(explain(linked), 'markdown') + JSON.stringify(agentManifest(linked)));
  `;
  const run = (env: Record<string, string>): string =>
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: join(repo, 'packages/inspect'), env: { ...process.env, ...env }, encoding: 'utf8' });
  const a = run({ LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'UTC' });
  const b = run({ LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8', TZ: 'Pacific/Kiritimati' });
  assert.equal(a, b);
});

test('the summary answers what the app does on its own, what it can reach, and what it can send', async () => {
  const text = renderExplanation(explain(await linkDefinition(readDefinition(kitchenSink))), 'text');
  assert.match(text, /On its own: it follows 9 rules/);
  assert.match(text, /It asks for permission to keep running while you are not using it/);
  assert.match(text, /It can act outside the app \(send, pay or publish\) through: alerts \(send\)/);
  assert.match(text, /Web origins it may contact: “https:\/\/images\.example\.com”/);
  assert.match(text, /It names 1 role: manager/);
});

test('a part’s permission requests are attributed and show the parent’s narrowing', async () => {
  const text = renderExplanation(explain(await linkDefinition(readDefinition(kitchenSink))), 'text');
  assert.match(text, /Send alerts \(for the included app budget\)/);
  assert.match(text, /Requested by the included app budget/);
  assert.match(text, /Limited to at most 5 times a day, narrowed by the app that includes it \(the included app asked for at most 10 times a day\)/);
  assert.match(text, /The app that includes it adds a condition: only when the size of the text in the request is less than 200/);
  assert.match(text, /This app declines it/);
});

test('markdown and text render the same structure', async () => {
  const explanation = explain(await linkDefinition(readDefinition(tripSavings)));
  const md = renderExplanation(explanation, 'markdown');
  assert.match(md, /^# App: “Trip Savings”/);
  assert.match(md, /\n## What it holds \(23\)\n/);
  const withPointers = renderExplanation(explanation, 'text', { pointers: true });
  assert.match(withPointers, /\[\/state\/goal\]/);
});

test('a definition that is not well formed is explained as far as possible without throwing', async () => {
  const broken = { oad: '0.1', id: 'com.example.broken', version: '1.0.0', meta: { name: 'Broken', description: 'x' }, state: { a: 5, b: { type: 'number', derive: '1 +' } }, actions: { go: { steps: 'nope' } }, rules: { r: { when: 7 } }, grants: { g: { capability: 'nothing', scopes: 'x' } } };
  const explanation = explain(await linkDefinition(broken as unknown as Definition));
  const text = renderExplanation(explanation, 'text');
  assert.match(text, /an expression that cannot be read: `1 \+`/);
  assert.ok(text.length > 0);
});
