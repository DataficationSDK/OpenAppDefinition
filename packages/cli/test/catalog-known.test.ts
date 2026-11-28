/**
 * `oad catalog` names the values a text type knows: all of them within its
 * bound, else the first ones and how many more, and says that another value
 * is accepted with a warning. A catalog may be a vendor's file, so its known
 * values are cleaned for the terminal like the rest of its text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MAX_KNOWN_LISTED } from '../src/commands/catalog.ts';
import { readJson, repo, run, tempDir, writeJson } from './helpers.ts';

test('the icon names of the core catalog are listed under their type, every one of them, with what another name gets', async () => {
  const core = readJson(join(repo, 'catalogs/core/core.oadcatalog.json'));
  const names = core.types.IconName.known as string[];
  const r = await run(['catalog', 'catalogs/core/core.oadcatalog.json']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n');
  const at = lines.findIndex((l) => l.startsWith('  IconName: '));
  assert.ok(at > 0, r.stdout);
  assert.equal(lines[at + 1], `    known values (${names.length}): ${names.join(', ')}; another value is accepted, and the checks warn with value.notKnown`);
  const j = JSON.parse((await run(['catalog', 'catalogs/core/core.oadcatalog.json', '--json'])).stdout);
  assert.deepEqual(j.catalog.types.find((t: { name: string }) => t.name === 'IconName').known, names);
});

test('known values that hold an escape sequence or a line break are printed as visible text inside quotes, and a long list is cut with a count', async () => {
  const t = tempDir();
  try {
    const catalog = readJson(join(repo, 'examples/catalogs/com.example.finance.oadcatalog.json'));
    const hostile = ['calm', '\u001b[2J\u001b[31mred', 'two\nOperations: none', 'a, b', '\u202eevil', '\u0085next'];
    const many = Array.from({ length: MAX_KNOWN_LISTED + 50 }, (_, i) => `v${i}`);
    catalog.types = { ...(catalog.types ?? {}), Mood: { description: 'A mood.', type: 'string', known: hostile }, Many: { description: 'Many values.', type: 'string', known: many } };
    const [contract, c] = Object.entries(catalog.contracts as Record<string, any>).find(([, x]) => x.kind === 'capability' && Object.keys(x.interface.operations ?? {}).length > 0)!;
    const op = Object.keys(c.interface.operations)[0]!;
    c.interface.operations[op].input = { ...(c.interface.operations[op].input ?? {}), mood: { type: { type: 'string', known: hostile }, description: 'How it feels.', required: false } };
    const file = join(t.dir, 'finance.oadcatalog.json');
    writeJson(file, catalog);
    for (const args of [['catalog', file], ['catalog', file, contract]]) {
      const r = await run(args);
      assert.doesNotMatch(r.stdout, /[\u001b\u0085\u202e\r]/, 'no raw control character reaches the terminal');
      const lines = r.stdout.split('\n');
      assert.ok(!lines.some((l) => l.startsWith('Operations: none')), 'a known value never starts a line of its own');
      const words = lines.find((l) => l.includes('known values (6): '));
      assert.ok(words !== undefined, r.stdout);
      assert.ok(words.includes('known values (6): calm, "\\u001b[2J\\u001b[31mred", "two\\nOperations: none", "a, b", "\\u202eevil", "\\u0085next"; '), words);
      assert.ok(words.includes('"\\u0085next"; another value is accepted, and the checks warn with value.notKnown'), words);
    }
    const r = await run(['catalog', file]);
    const lines = r.stdout.split('\n');
    const many1 = lines[lines.findIndex((l) => l.startsWith('  Many: ')) + 1]!;
    assert.equal(many1, `    known values (${many.length}): ${many.slice(0, MAX_KNOWN_LISTED).join(', ')} and 50 more; another value is accepted, and the checks warn with value.notKnown`);
    const mood = lines[lines.findIndex((l) => l.startsWith('  Mood: ')) + 1]!;
    assert.match(mood, /^ {4}known values \(6\): /);
    // The JSON output gives the values themselves, escaped as JSON escapes them.
    const j = JSON.parse((await run(['catalog', file, '--json'])).stdout);
    assert.deepEqual(j.catalog.types.find((x: { name: string }) => x.name === 'Mood').known, hostile);
  } finally {
    t.done();
  }
});
