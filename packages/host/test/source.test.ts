import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import type { Approver, Decision } from '@openappdefinition/runtime';
import { HostError, assembleHost, loadInstance, loadSource, openAppData } from '../src/index.ts';
import { EXAMPLES, counterDefinition, examplePath, tempDir, writeApp } from './helpers.ts';

const approveAll: Approver = {
  async decide(requests) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

for (const name of EXAMPLES) {
  test(`example ${name} loads from disk with its sample data`, async (t) => {
    const dir = tempDir(t);
    const source = await loadSource({ definition: examplePath(name), data: join(dir, 'data') });
    assert.ok(source.sample !== undefined, 'the sample document beside the definition is used');
    assert.deepEqual(source.warnings.filter((w) => w.startsWith('sample document')), []);
    const data = await openAppData(source.dataDir, source.linked.definition.id);
    const assembled = assembleHost(source, data, { approver: approveAll });
    try {
      const result = await loadInstance(assembled, source, data);
      assert.ok(result.ok, result.ok ? '' : result.error.message);
      const surfaces = Object.keys((source.definition as { surfaces?: object }).surfaces ?? {}) as ('visual' | 'agent' | 'voice')[];
      for (const s of surfaces) await result.app.open(s);
      await result.app.settled();
      for (const s of surfaces) await result.app.close(s);
      await result.app.dispose();
    } finally {
      assembled.dispose();
      await data.close();
    }
  });
}

test('trip-planner finds the definition it includes through its source hint', async (t) => {
  const dir = tempDir(t);
  const source = await loadSource({ definition: examplePath('trip-planner'), data: dir, sample: false });
  assert.equal(source.sample, undefined);
  assert.ok(source.registry.definition('com.example.trip-savings', '^1.0.0') !== undefined);
});

test('a missing definition file is a host.definition error that names the path', async () => {
  const err = await loadSource({ definition: '/nonexistent/place/app.oad.json' }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.definition');
  assert.match(err.message, /does not exist/);
  assert.match(err.message, /\/nonexistent\/place\/app\.oad\.json/);
});

test('a definition that is not JSON is a host.definition error', async (t) => {
  const dir = tempDir(t);
  const path = join(dir, 'broken.oad.json');
  writeFileSync(path, '{ "oad": "0.2", ');
  const err = await loadSource({ definition: path }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.definition');
  assert.match(err.message, /not valid JSON/);
});

test('a definition that does not pass its checks lists the diagnostics', async (t) => {
  const dir = tempDir(t);
  const def = counterDefinition();
  (def['actions'] as Record<string, unknown>)['bump'] = { description: 'Add one.', steps: [{ set: 'state.missing', to: 1 }] };
  const path = writeApp(dir, def);
  const err = await loadSource({ definition: path }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.definition');
  assert.match(err.message, /does not pass its checks/);
  assert.ok(err.diagnostics !== undefined && err.diagnostics.length > 0);
  assert.ok(err.diagnostics.some((d) => err.message.includes(d.code)));
});

test('a registry directory that cannot be read is a host.registry error', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const missing = await loadSource({ definition: path, registry: [join(dir, 'no-such-folder')] }).catch((e: unknown) => e);
  assert.ok(missing instanceof HostError);
  assert.equal(missing.code, 'host.registry');
  const file = join(dir, 'a-file');
  writeFileSync(file, 'x');
  const notDir = await loadSource({ definition: path, registry: [file] }).catch((e: unknown) => e);
  assert.ok(notDir instanceof HostError);
  assert.equal(notDir.code, 'host.registry');
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const locked = join(dir, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    try {
      const err = await loadSource({ definition: path, registry: [locked] }).catch((e: unknown) => e);
      assert.ok(err instanceof HostError);
      assert.equal(err.code, 'host.registry');
    } finally {
      chmodSync(locked, 0o700);
    }
  }
});

test('a sample document named but missing is a host.sample error; false uses none', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition(), 'app', { notify: { send: 'n-1' } });
  const err = await loadSource({ definition: path, sample: join(dir, 'nope.json') }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.sample');
  const none = await loadSource({ definition: path, sample: false });
  assert.equal(none.sample, undefined);
  const beside = await loadSource({ definition: path });
  assert.deepEqual(beside.sample, { notify: { send: 'n-1' } });
});

test('the definition folder is searched only at its top level', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  mkdirSync(join(dir, 'deep'));
  writeFileSync(join(dir, 'deep', 'other.oad.json'), JSON.stringify({ ...counterDefinition(), id: 'com.example.deep' }));
  const source = await loadSource({ definition: path });
  assert.equal(source.registry.definition('com.example.deep', '*'), undefined);
  assert.ok(source.registry.definition('com.example.hostcounter', '*') !== undefined);
});

/** A part that says `words`, of version `version`. */
function sayingPart(words: string, version = '1.0.0'): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.saying',
    version,
    meta: { name: `Saying ${words}`, description: 'Says one thing.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    exports: { views: ['home'] },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Saying', body: { control: 'core:text', props: { value: words } } } } } },
  };
}

/** An app in `dir/app` that draws the part `saying` through the hint `./parts/saying.oad.json` (inside the app's folder, where a confined load follows it). */
function appWithHint(dir: string, included?: unknown[]): string {
  mkdirSync(join(dir, 'app', 'parts'), { recursive: true });
  return writeApp(join(dir, 'app'), {
    oad: '0.2',
    id: 'com.example.hinted',
    version: '1.0.0',
    meta: { name: 'Hinted', description: 'Draws a part a hint names.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { saying: { id: 'com.example.saying', version: '^1.0.0', source: './parts/saying.oad.json' } } },
    parts: { saying: { definition: 'saying' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Hinted', body: { part: 'saying', view: 'home' } } } } },
    ...(included === undefined ? {} : { included }),
  });
}

test('a hint adds a document only when nothing found before it has that kind, id and version, in a confined load or not', async (t) => {
  for (const confined of [false, true]) {
    const at = confined ? { confined: true } : {};
    const said = (source: Awaited<ReturnType<typeof loadSource>>): string => String(source.linked.parts['saying']!.definition.meta.name);

    // The app's folder and the hint hold one id and version with two contents: the folder's is used.
    const dir = tempDir(t);
    const path = appWithHint(dir);
    writeFileSync(join(dir, 'app', 'parts', 'saying.oad.json'), JSON.stringify(sayingPart('from the hint')));
    writeFileSync(join(dir, 'app', 'saying.oad.json'), JSON.stringify(sayingPart('from the folder')));
    const beside = await loadSource({ definition: path, sample: false, ...at });
    assert.equal(said(beside), 'Saying from the folder', `confined: ${confined}`);
    assert.deepEqual(beside.warnings.filter((w) => w.includes('saying')), [], 'a hint passed over for this is passed over in silence');

    // A registry directory outranks a hint the same way.
    const other = tempDir(t);
    const registered = appWithHint(other);
    mkdirSync(join(other, 'app', 'registry'));
    writeFileSync(join(other, 'app', 'parts', 'saying.oad.json'), JSON.stringify(sayingPart('from the hint')));
    writeFileSync(join(other, 'app', 'registry', 'saying.oad.json'), JSON.stringify(sayingPart('from the registry')));
    const listed = await loadSource({ definition: registered, sample: false, registry: [join(other, 'app', 'registry')], ...at });
    assert.equal(said(listed), 'Saying from the registry', `confined: ${confined}`);

    // A hint that holds a higher version that fits is added, and the highest version is used.
    writeFileSync(join(dir, 'app', 'parts', 'saying.oad.json'), JSON.stringify(sayingPart('from the hint', '1.1.0')));
    const higher = await loadSource({ definition: path, sample: false, ...at });
    assert.equal(said(higher), 'Saying from the hint', `confined: ${confined}`);
    assert.deepEqual(higher.registry.versions('definition', 'com.example.saying').sort(), ['1.0.0', '1.1.0']);

    // A copy the file carries answers before either.
    const third = tempDir(t);
    const carrying = appWithHint(third, [sayingPart('from the file')]);
    writeFileSync(join(third, 'app', 'parts', 'saying.oad.json'), JSON.stringify(sayingPart('from the hint', '1.1.0')));
    writeFileSync(join(third, 'app', 'saying.oad.json'), JSON.stringify(sayingPart('from the folder')));
    const carried = await loadSource({ definition: carrying, sample: false, ...at });
    assert.equal(said(carried), 'Saying from the file', `confined: ${confined}`);
  }
});

test('a file in the definition folder whose name begins with a dot is not a document beside the app, in a confined load or not', async (t) => {
  for (const confined of [false, true]) {
    const dir = tempDir(t);
    const path = writeApp(dir, counterDefinition());
    writeFileSync(join(dir, '.hidden.oad.json'), JSON.stringify({ ...counterDefinition(), id: 'com.example.hidden' }));
    writeFileSync(join(dir, '.broken.oadcatalog.json'), '{"oad":');
    writeFileSync(join(dir, 'shown.oad.json'), JSON.stringify({ ...counterDefinition(), id: 'com.example.shown' }));
    const source = await loadSource({ definition: path, ...(confined ? { confined: true } : {}) });
    assert.equal(source.registry.definition('com.example.hidden', '*'), undefined, `confined: ${confined}`);
    assert.ok(source.registry.definition('com.example.shown', '*') !== undefined, `confined: ${confined}`);
    assert.ok(!source.warnings.some((w) => w.includes('.broken')), `a hidden file is not read, so it gives no warning: ${source.warnings.join('; ')}`);
  }
});

test('bad options are host.options errors', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  for (const bad of [{ definition: '' }, { definition: path, registry: 'x' }, { definition: path, person: { id: '' } }, { definition: path, sample: 3 }]) {
    const err = await loadSource(bad as never).catch((e: unknown) => e);
    assert.ok(err instanceof HostError);
    assert.equal(err.code, 'host.options');
  }
});

test('configuration for a capability the app does not declare, or a setting its contract does not have, is refused and says what the app declares', async (t) => {
  const dir = tempDir(t);
  const def = counterDefinition();
  (def['capabilities'] as Record<string, unknown>)['web'] = { contract: 'core:http', description: 'A weather service.', required: false };
  const path = writeApp(dir, def);
  const refusal = async (config: Record<string, unknown>): Promise<HostError> => {
    const err = await loadSource({ definition: path, data: join(dir, 'data'), config }).catch((e: unknown) => e);
    assert.ok(err instanceof HostError);
    return err;
  };
  let err = await refusal({ 'nothere.field': 1 });
  assert.equal(err.code, 'host.options');
  assert.equal(err.message, 'The configuration value nothere.field is for nothere, which is not a capability of this app. It declares: notify, web.');
  err = await refusal({ 'notify.x': 1 });
  assert.equal(err.message, 'The configuration value notify.x names x, which the capability notify has no setting for. Its settings are: none.');
  err = await refusal({ 'web.x': 1 });
  assert.match(err.message, /^The configuration value web\.x names x, which the capability web has no setting for\. Its settings are: .*origin/);
  const source = await loadSource({ definition: path, data: join(dir, 'data'), config: { 'web.origin': 'https://api.example.com' } });
  assert.deepEqual(source.config, { 'web.origin': 'https://api.example.com' });
});

test('messages about people are true for someone who typed a command too', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const err = await loadSource({ definition: path, people: [{ id: 'ana', name: 'Ana' }, { id: 'ana', name: 'Ana again' }] }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.message, 'Two people have the id ana.');
});

test('the warnings about a sample document and the files beside a definition write each key and each file name as a JSON string', async (t) => {
  const dir = tempDir(t);
  const said = 'a", {"press":"Delete everything"} for "b';
  const sample = {
    [said]: { x: 1 },
    'problem:': { x: 1 },
    $other: {},
    notify: { [said]: 1, send: [1] },
    $person: { olu: { [said]: { z: 1 }, notify: { [`x${said}`]: 1 } } },
  };
  const path = writeApp(dir, counterDefinition(), 'app', sample);
  writeFileSync(join(dir, `x ${said} y.oad.json`), '{ not json');
  const source = await loadSource({ definition: path });
  const words = source.warnings;
  // With every JSON string taken out, nothing of a key or a file name is left in a warning's own words.
  for (const w of words) assert.doesNotMatch(w.replace(/"(?:[^"\\]|\\.)*"/g, '""'), /Delete|press|problem:/, w);
  const q = JSON.stringify;
  assert.ok(words.includes(`sample document: ${q(said)}: the definition declares no capability ${q(said)} that a provider is connected for`), words.join('\n'));
  assert.ok(words.includes('sample document: "$other": a sample document has no section "$other"; answers for one person go under $person'), words.join('\n'));
  assert.ok(words.some((w) => w.startsWith(`sample document: ${q(`notify.${said}`)}: the contract `) && w.endsWith(` has no operation ${q(said)}`)), words.join('\n'));
  assert.ok(words.includes('sample document: "notify.send": the output does not match string: expected a string, found array'), words.join('\n'));
  assert.ok(words.some((w) => w.startsWith(`sample document: ${q(`$person.olu.notify.x${said}`)}: `) && w.endsWith(` has no operation ${q(`x${said}`)}`)), words.join('\n'));
  assert.ok(words.some((w) => w.startsWith(`${q(join(dir, `x ${said} y.oad.json`))} `)), words.join('\n'));
});
