/**
 * A look reads only inside the app's folder (the folder of the definition's
 * real path) and its registry directories, quotes nothing from a file that is
 * not JSON, and names files without a path of the machine: by
 * their path in the definition's folder, or by their base name.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import type { LookResult } from '../src/look.ts';
import { CORE, NOW, longApp, writeApp } from './look-fixtures.ts';

/** The result as JSON and as text: what a caller could print. */
function everything(r: LookResult): string {
  return `${JSON.stringify(r)}\n${lookText(r)}`;
}

function assertNoMachinePath(r: LookResult): void {
  const all = everything(r);
  for (const p of [tmpdir(), homedir(), process.cwd()]) assert.ok(!all.includes(p), `the result holds the path ${p}`);
}

/** A folder `app` for the app and one beside it, `outside`, holding a file that is not JSON; both removed after the test. */
function folders(t: { after(fn: () => void): void }, definition: Record<string, unknown>): { path: string; app: string; outside: string; secret: string } {
  const base = mkdtempSync(join(tmpdir(), 'oad-look-files-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const app = join(base, 'app');
  const outside = join(base, 'outside');
  mkdirSync(app);
  mkdirSync(outside);
  const path = join(app, 'app.oad.json');
  writeFileSync(path, JSON.stringify(definition));
  const secret = join(outside, 'secret.oad.json');
  writeFileSync(secret, 'SECRETTOKEN and more');
  return { path, app, outside, secret };
}

test('a source hint that climbs out of the folder is passed over, and nothing of the file comes back', async (t) => {
  const definition = longApp(1);
  definition['uses'] = { catalogs: { core: CORE }, definitions: { other: { id: 'com.example.other', version: '^1.0.0', source: '../outside/secret.oad.json' } } };
  const { outside, path } = folders(t, definition);
  // The part lies only outside, so the checks fail for want of it, and the note says why it was not found.
  writeFileSync(join(outside, 'secret.oad.json'), JSON.stringify({ ...longApp(1), id: 'com.example.other', meta: { name: 'SECRETTOKEN' } }));
  const r = await look({ definition: path }, { now: NOW });
  assert.equal(r.ok, false);
  assert.ok((r.diagnostics as { code: string }[] | undefined)?.some((d) => d.code === 'uses.definitionNotFound'), JSON.stringify(r.diagnostics));
  assert.doesNotMatch(everything(r), /SECRETTOKE/);
  // The host names a file in its warnings as a JSON string.
  assert.ok(r.notes.includes('the included definition "../outside/secret.oad.json" lies outside the app\'s folder and was not read'), r.notes.join('\n'));
  assert.match(lookText(r), /the included definition "\.\.\/outside\/secret\.oad\.json" lies outside the app's folder and was not read/);
  assertNoMachinePath(r);
});

test('a symbolic link in the folder that leads out is not read', async (t) => {
  const { app, secret, path } = folders(t, longApp(1));
  symlinkSync(secret, join(app, 'evil.oad.json'));
  const r = await look({ definition: path }, { now: NOW });
  assert.equal(r.ok, true, r.failure);
  assert.doesNotMatch(everything(r), /SECRETTOKE/);
  assert.ok(r.notes.includes('"evil.oad.json" lies outside the app\'s folder and was not read'), r.notes.join('\n'));
  assertNoMachinePath(r);
});

test('a file of the registry or the folder that is not JSON is named, and nothing of it is quoted', async (t) => {
  const { app, outside, path } = folders(t, longApp(1));
  mkdirSync(join(outside, 'deep'));
  writeFileSync(join(outside, 'deep', 'bad.oadcatalog.json'), 'PASSWDLIKE: root');
  writeFileSync(join(app, 'broken.oaddesign.json'), '{"tokens": SECRET}');
  const r = await look({ definition: path, registry: [outside] }, { now: NOW });
  assert.equal(r.ok, true, r.failure);
  const all = everything(r);
  assert.doesNotMatch(all, /SECRETTOKE|PASSWDLIKE|SECRET\}/);
  assert.ok(r.notes.includes('"bad.oadcatalog.json" is not valid JSON'), r.notes.join('\n'));
  assert.ok(r.notes.includes('"broken.oaddesign.json" is not valid JSON'), r.notes.join('\n'));
  // The file outside that is not JSON lies in the registry directory, which is searched, and is named by its path there.
  assert.ok(r.notes.includes('"secret.oad.json" is not valid JSON'), r.notes.join('\n'));
  assertNoMachinePath(r);
});

test('a sample outside the app\'s folder, or a link beside the definition that leads out, is refused without being read', async (t) => {
  const { app, outside, path } = folders(t, longApp(1));
  const keys = join(outside, 'keys.json');
  writeFileSync(keys, JSON.stringify({ apiKey: 'value-of-the-key' }));
  const sample = await look({ definition: path, sample: keys }, { now: NOW });
  assert.equal(sample.ok, false);
  assert.equal(sample.failure, "The sample document keys.json lies outside the app's folder, so it was not read.");
  assert.doesNotMatch(everything(sample), /apiKey|value-of-the-key/);
  symlinkSync(keys, join(app, 'sample-data.json'));
  const beside = await look({ definition: path }, { now: NOW });
  assert.equal(beside.failure, "The sample document sample-data.json lies outside the app's folder, so it was not read.");
  for (const r of [sample, beside]) assertNoMachinePath(r);
});

test('a definition that is a link is opened, its folder is where the link leads, and a sample beside the link is not used', async (t) => {
  const { app, outside } = folders(t, longApp(1));
  writeFileSync(join(outside, 'real.oad.json'), JSON.stringify(longApp(1)));
  symlinkSync(join(outside, 'real.oad.json'), join(app, 'linked.oad.json'));
  // A sample beside the link that would not fit the app: used, it would fail the look.
  writeFileSync(join(app, 'sample-data.json'), 'BESIDELINK not json');
  const linked = await look({ definition: join(app, 'linked.oad.json') }, { now: NOW });
  assert.equal(linked.ok, true, linked.failure);
  assert.equal(linked.failure, undefined);
  assert.doesNotMatch(everything(linked), /BESIDELINK|sample-data\.json/);
  // The same sample beside the real file is the one that is read.
  writeFileSync(join(outside, 'sample-data.json'), 'BESIDEREAL not json');
  const real = await look({ definition: join(app, 'linked.oad.json') }, { now: NOW });
  assert.equal(real.ok, false);
  assert.equal(real.failure, 'The sample document sample-data.json is not valid JSON.');
  assert.doesNotMatch(everything(real), /BESIDEREAL|BESIDELINK/);
  for (const r of [linked, real]) assertNoMachinePath(r);
});

test('a definition that is not JSON is named by its path in its folder, and a missing one by its name', async (t) => {
  const path = writeApp(t, longApp(1));
  mkdirSync(join(dirname(path), 'sub'));
  writeFileSync(join(dirname(path), 'sub', 'draft.oad.json'), 'not { json');
  const r = await look({ definition: join(dirname(path), 'sub', 'draft.oad.json') }, { now: NOW });
  assert.equal(r.failure, 'The definition file draft.oad.json is not valid JSON.');
  const missing = await look({ definition: join(dirname(path), 'gone.oad.json') }, { now: NOW });
  assert.equal(missing.failure, 'The definition file gone.oad.json does not exist.');
  for (const x of [r, missing]) assertNoMachinePath(x);
});
