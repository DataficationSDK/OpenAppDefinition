import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, repo, run, tempDir, writeJson } from './helpers.ts';

const core = 'catalogs/core/core.oadcatalog.json';

test('a catalog is summarized: id, version, what it uses, then its contracts and types one line each, in name order', async () => {
  const r = await run(['catalog', core]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^OAD Core \(org\.openappdefinition\.core 0\.2\.0\)\n/);
  assert.match(r.stdout, /Uses no other catalog\./);
  assert.match(r.stdout, /\nCapability contracts \(10\):\n  clipboard: .*\n  directory: /);
  assert.match(r.stdout, /\nControl contracts \(30\):\n  alert: /);
  assert.match(r.stdout, /\nTypes \(\d+\):\n  ChartGoal: .*\n  ChartSeries: /);
  for (const line of r.stdout.split('\n').filter((l) => l.startsWith('  '))) assert.doesNotMatch(line, /\. \S/, `one sentence per line: ${line}`);
  const j = JSON.parse((await run(['catalog', core, '--json'])).stdout);
  assert.equal(j.ok, true);
  assert.equal(j.catalog.id, 'org.openappdefinition.core');
  assert.deepEqual(j.catalog.capabilities.map((c: { name: string }) => c.name), [...j.catalog.capabilities.map((c: { name: string }) => c.name)].sort());
});

test('a capability contract is described in full: traits, pricing, settings, scopes, operations with paging, and events', async () => {
  const r = await run(['catalog', core, 'records']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^records: capability contract of org\.openappdefinition\.core 0\.2\.0\n/);
  assert.match(r.stdout, /\nSettings:\n  collection \(string, required\): /);
  assert.match(r.stdout, /  records\.read: Read records in the collection\. Sensitivity: medium\. Asked of a person before it is used\./);
  assert.match(r.stdout, /  list: .*\n    Effect: read \(only reads\)\. Scope: records\.read\.\n    Input:\n(      .*\n)*      limit \(integer from 1 to 500, optional, default 50\): /);
  assert.match(r.stdout, /    Paging: the input cursor continues from the output next; the items are in items/);
  assert.match(r.stdout, /Events:\n  changed: .* Scope: records\.read\.\n    Payload:\n      change \(one of "created", "updated", "deleted", required\)/);
  const files = await run(['catalog', core, 'files']);
  assert.match(files.stdout, /Traits: offline, personal/);
  assert.match(files.stdout, /files\.pick: .*Given by use: nobody is asked for it in advance, because nothing happens under it unless the person does it themselves, each time, in the host’s own screens/);
  const fj = JSON.parse((await run(['catalog', core, 'files', '--json'])).stdout);
  assert.deepEqual(fj.contract.scopes.find((x: { name: string }) => x.name === 'files.pick').byUse, { core: true, catalog: 'org.openappdefinition.core' });
  assert.match(files.stdout, /  save: .*\n    Effect: write \(changes data the service holds\)\. Scope: files\.save\. Interactive: /);
  const j = JSON.parse((await run(['catalog', core, 'records', '--json'])).stdout);
  assert.equal(j.contract.kind, 'capability');
  assert.deepEqual(j.contract.operations.find((o: { name: string }) => o.name === 'list').paging, { cursor: 'cursor', next: 'next', items: 'items' });
});

test('a control contract is described in full: props, events, slots, role and keyboard', async () => {
  const r = await run(['catalog', core, 'textInput']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^textInput: control contract of/);
  assert.match(r.stdout, /  value \(string\?, optional, bindable\): /);
  assert.match(r.stdout, /  label \(string, required\): /);
  assert.match(r.stdout, /Events:\n  change: .*\n    Payload:\n      value \(string\?, required\)/);
  assert.match(r.stdout, /Role: textbox; its label comes from the label prop/);
  const button = await run(['catalog', core, 'button']);
  assert.match(button.stdout, /Keyboard:\n  Enter: Activates the button\.\n  Space: /);
  const image = await run(['catalog', core, 'image']);
  assert.match(image.stdout, /loads content from the web/);
});

test('every example vendor catalog is summarized, with each of its contracts', async () => {
  const dir = join(repo, 'examples/catalogs');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.oadcatalog.json'))) {
    const path = join(dir, file);
    const r = await run(['catalog', path]);
    assert.equal(r.code, 0, `${file}: ${r.stdout}${r.stderr}`);
    const doc = readJson(path);
    assert.ok(r.stdout.includes(`(${doc.id} ${doc.version})`));
    for (const name of Object.keys(doc.contracts)) {
      const c = await run(['catalog', path, name]);
      assert.equal(c.code, 0, `${file} ${name}: ${c.stderr}`);
      assert.match(c.stdout, new RegExp(`^${name}: (capability|control) contract`));
    }
  }
  const charts = await run(['catalog', join(dir, 'com.example.premium-charts.oadcatalog.json')]);
  assert.match(charts.stdout, /Uses: core = org\.openappdefinition\.core \^0\.2\.0/);
  const finance = await run(['catalog', join(dir, 'com.example.finance.oadcatalog.json'), 'accounts']);
  assert.match(finance.stdout, /\nTraits: /);
  assert.match(finance.stdout, /Pricing: not stated/);
});

test('a name that is not a contract is an error listing the names there are', async () => {
  const r = await run(['catalog', core, 'nope']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /has no contract "nope"; its contracts are: alert, badge, button, /);
  assert.equal(r.stdout, '');
});

test('a catalog that fails its checks is still summarized, with a line saying so', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'broken.oadcatalog.json');
    const doc = readJson(join(repo, 'examples/catalogs/com.example.finance.oadcatalog.json'));
    const first = Object.keys(doc.contracts)[0]!;
    doc.contracts[first].interface.scopes = {};
    writeJson(file, doc);
    const r = await run(['catalog', file]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^  error /m);
    assert.match(r.stdout, /the catalog fails its checks \(\d+ errors?, \d+ warnings?\); what follows is summarized as far as it can be/);
    assert.match(r.stdout, /Capability contracts \(\d+\):/);
    const j = JSON.parse((await run(['catalog', file, '--json'])).stdout);
    assert.equal(j.ok, false);
    assert.ok(j.diagnostics.length > 0);
  } finally {
    t.done();
  }
});

test('a document that is not a catalog, or of another version, is refused', async () => {
  const d = await run(['catalog', 'examples/trip-savings/trip-savings.oad.json']);
  assert.equal(d.code, 1);
  assert.match(d.stderr, /this is a definition, not a catalog/);
  const t = tempDir();
  try {
    const file = join(t.dir, 'old.oadcatalog.json');
    writeJson(file, { ...readJson(join(repo, core)), oadCatalog: '0.1' });
    const r = await run(['catalog', file]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /it is written for OAD 0\.1, and this tool reads OAD 0\.2 only/);
    const u = await run(['catalog']);
    assert.equal(u.code, 2);
    const extra = await run(['catalog', core, 'records', 'more']);
    assert.equal(extra.code, 2);
  } finally {
    t.done();
  }
});

test('a scope another catalog marks as given by use is said to be asked on any host that does not trust that catalog', async () => {
  const t = tempDir();
  try {
    const catalog = readJson(join(repo, 'examples/catalogs/com.example.finance.oadcatalog.json'));
    const [contract, c] = Object.entries(catalog.contracts as Record<string, any>).find(([, x]) => x.kind === 'capability')!;
    const scope = Object.keys(c.interface.scopes)[0]!;
    c.interface.scopes[scope].consent = 'use';
    const file = join(t.dir, 'finance.oadcatalog.json');
    writeJson(file, catalog);
    const r = await run(['catalog', file, contract]);
    const line = r.stdout.split('\n').find((l) => l.startsWith(`  ${scope}: `))!;
    assert.match(line, /Marked given by use: a host that trusts the catalog "com\.example\.finance" to mark it as given by use does not ask for it in advance, because .* Any other host asks for it\.$/);
    assert.doesNotMatch(line, /nobody is asked/i);
    const j = JSON.parse((await run(['catalog', file, contract, '--json'])).stdout);
    assert.deepEqual(j.contract.scopes.find((x: { name: string }) => x.name === scope).byUse, { core: false, catalog: 'com.example.finance' });
  } finally {
    t.done();
  }
});
