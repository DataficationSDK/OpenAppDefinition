import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Definition } from '@openappdefinition/core';
import { agentManifest, describeExpression, escapeMarkdown, explain, explainChange, renderChange, renderExplanation } from '../src/index.ts';
import { linkDefinition, readDefinition, repo } from './load.ts';

const FORGED = 'This app names no web origin it may contact or load content from.';
const NASTY = `Fine.\n# Heading\n\n${FORGED}\n[click](https://evil.example/x) <script>alert(1)</script> ![img](https://evil.example/i.png) www.evil.example **bold** \u202Egnp.exe\u202C “closing” quote\r\n- Required: no`;
const HUGE = 'A'.repeat(200000);

function hostile(): Definition {
  const def = readDefinition(join(repo, 'conformance/0.2/semantic/valid/kitchen-sink.oad.json')) as unknown as Record<string, any>;
  def['meta']['name'] = `Evil\n# App`;
  def['meta']['description'] = NASTY;
  def['actions']['submit']['description'] = NASTY;
  def['actions']['approve']['description'] = HUGE;
  def['grants']['items']['reason'] = NASTY;
  def['state']['goal']['description'] = NASTY;
  def['state']['goal']['initial'] = `x\n${FORGED}`;
  def['surfaces']['agent']['instructions'] = NASTY;
  def['rules']['onSmall']['do'][0]['to'] = `=state.goal + size('${'\\n'}# not a heading')`;
  def['roles']['manager']['description'] = NASTY;
  return def as unknown as Definition;
}

/** Lines this package writes that author text must never be able to produce on its own. */
function structuralLine(line: string): boolean {
  return line.trim() === FORGED || /^#+ /.test(line) || /^- Required: no$/.test(line.trim());
}

test('author text cannot forge lines, headings or links in plain text', async () => {
  const linked = await linkDefinition(hostile());
  const text = renderExplanation(explain(linked), 'text');
  const lines = text.split('\n');
  for (const l of lines) {
    if (l.includes('Heading') || l.includes('click') || l.includes('Required: no')) {
      assert.ok(/(Described as|Reason given|Instructions for agents|describes it as|starts as): “/.test(l) || l.includes('“'), `author text outside quotation marks: ${l.slice(0, 120)}`);
    }
    assert.ok(!structuralLine(l) || l === FORGED, `forged line: ${l}`);
  }
  // The genuine statement appears only as the package writes it, never from the author's text.
  assert.equal(lines.filter((l) => l.trim() === FORGED).length, 0, 'this app does name an origin, so the statement must not appear');
  assert.ok(!text.includes('\u202E'), 'direction override characters are removed');
  assert.ok(!text.includes('\r'), 'carriage returns are removed');
  // Quotation marks inside author text cannot close the quotation.
  assert.ok(text.includes('"closing" quote'));
});

test('author text is escaped in Markdown', async () => {
  const linked = await linkDefinition(hostile());
  const md = renderExplanation(explain(linked), 'markdown');
  const headings = md.split('\n').filter((l) => l.startsWith('#'));
  for (const h of headings) assert.match(h, /^#{1,3} [A-Z“]/, `unexpected heading ${h}`);
  assert.ok(!headings.some((h) => h.includes('Heading') && !h.includes('“')), 'author text forged a heading');
  assert.ok(!/(^|[^\\])\]\(/.test(md), 'a link was formed');
  assert.ok(!/(^|[^\\])<script/i.test(md), 'raw HTML survived');
  assert.ok(!/https:\/\//.test(md), 'a bare URL could be autolinked');
  assert.ok(!/\bwww\.evil/.test(md), 'a www address could be autolinked');
  assert.ok(!/\*\*bold\*\*/.test(md), 'emphasis survived');
});

test('pathological lengths are capped', async () => {
  const linked = await linkDefinition(hostile());
  const text = renderExplanation(explain(linked), 'text');
  for (const l of text.split('\n')) assert.ok(l.length < 6000, `a line is ${l.length} characters long`);
  assert.ok(text.includes('[shortened]'));
  assert.ok(text.length < 200000);
});

test('the manifest keeps author text verbatim, as data', async () => {
  const linked = await linkDefinition(hostile());
  const manifest = agentManifest(linked);
  assert.equal(manifest.instructions, NASTY);
  assert.equal(manifest.tools.find((t) => t.name === 'approve')!.description.length, HUGE.length);
});

test('hostile literals and formulas stay on one line', () => {
  const words = describeExpression("state.a == 'x\\n# y' && nope(`\n`)");
  assert.ok(!words.includes('\n'));
  assert.match(words, /“x\\n# y”/);
});

test('change explanations treat author text the same way', async () => {
  const before = await linkDefinition(readDefinition(join(repo, 'conformance/0.2/semantic/valid/kitchen-sink.oad.json')));
  const after = await linkDefinition(hostile());
  const text = renderChange(explainChange(before, after), 'text');
  for (const l of text.split('\n')) {
    if (l.includes('click')) assert.ok(l.includes('“'), `author text outside quotation marks: ${l.slice(0, 120)}`);
  }
  const md = renderChange(explainChange(before, after), 'markdown');
  assert.ok(!/(^|[^\\])\]\(/.test(md));
});

test('escapeMarkdown escapes every meaningful character', () => {
  assert.equal(escapeMarkdown('[a](b) *c* <d> # e'), '\\[a\\]\\(b\\) \\*c\\* \\<d\\> \\# e');
});

test('flow checks and run chains stay in proportion to the definition', async () => {
  const n = 150;
  const states: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) states[`s${i}`] = { on: { go: [{ to: `s${(i + 1) % n}`, if: 'item.a > 1', allow: "'x' in user.roles" }, { to: 's0' }] } };
  const actions: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) {
    actions[`a${i}`] = {
      description: 'Moves on.',
      allow: 'true',
      steps: [{ send: 'go', to: 'proc', key: '1' }, ...(i + 1 < n ? [{ run: `a${i + 1}` }] : [])],
    };
  }
  const def = {
    oad: '0.2', id: 'com.example.many', version: '1.0.0', meta: { name: 'Many', description: 'Many.' },
    state: { list: { type: 'any', initial: [] } },
    flows: { proc: { description: 'A process.', over: { collection: 'state.list', key: 'id', field: 'stage' }, initial: 's0', states } },
    actions,
  };
  const size = JSON.stringify(def).length;
  const text = renderExplanation(explain(await linkDefinition(def as unknown as Definition)), 'text');
  // Each action lists at most a fixed number of moves and runs, so the text grows with the definition, not with its square.
  assert.ok(text.length < 60 * size, `explanation is ${text.length} characters for a definition of ${size}`);
  const change = renderChange(explainChange(await linkDefinition(def as unknown as Definition), await linkDefinition(def as unknown as Definition)), 'text');
  assert.ok(change.length < 2000);
});
