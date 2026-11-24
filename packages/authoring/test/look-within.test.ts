/**
 * A look kept to the folder its caller keeps apps in (`within`) opens no
 * definition elsewhere, and a document that is not an OAD 0.2 definition is
 * named as such and nothing more: no checks are run on it, so nothing it holds
 * comes back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import type { LookResult } from '../src/look.ts';
import { NOW } from './look-fixtures.ts';

function everything(r: LookResult): string {
  return `${JSON.stringify(r)}\n${lookText(r)}`;
}

/** A document that says it is OAD 0.2 and whose checks would quote its values. */
const CREDS = {
  oad: '0.2',
  id: 'SECRETV2',
  version: 'SECRETV3',
  meta: { name: 'SECRETV4' },
  client_secret: 'SECRETV5',
  token: { value: 'SECRETV9' },
  state: { a: { type: 'SECRETV6' } },
  uses: { catalogs: { core: { id: 'SECRETV7', version: 'SECRETV8' } } },
};

/** A folder `apps` the caller keeps its apps in, with `apps/app`, and a folder `outside` beside it; removed after the test. */
function folders(t: { after(fn: () => void): void }): { base: string; apps: string; app: string; outside: string } {
  const base = mkdtempSync(join(tmpdir(), 'oad-look-within-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const apps = join(base, 'apps');
  const app = join(apps, 'app');
  const outside = join(base, 'outside');
  mkdirSync(app, { recursive: true });
  mkdirSync(outside);
  return { base, apps, app, outside };
}

test('a definition outside within is not opened, and nothing it holds comes back; the same file inside gives its diagnostics', async (t) => {
  const { apps, app, outside } = folders(t);
  writeFileSync(join(outside, 'creds.json'), JSON.stringify(CREDS));
  writeFileSync(join(app, 'creds.json'), JSON.stringify(CREDS));
  const out = await look({ definition: join(outside, 'creds.json'), within: apps }, { now: NOW });
  assert.equal(out.ok, false);
  assert.equal(out.diagnostics, undefined);
  assert.equal(out.failure, 'The definition file creds.json lies outside the folder the apps are kept in (within), so it was not opened.');
  assert.doesNotMatch(everything(out), /SECRETV|client_secret/);
  // A path that climbs out of within as written is outside too.
  const climbed = await look({ definition: join(apps, '..', 'outside', 'creds.json'), within: apps }, { now: NOW });
  assert.equal(climbed.ok, false);
  assert.doesNotMatch(everything(climbed), /SECRETV|client_secret/);
  // The positive control: inside within, the same file is opened and its checks quote it.
  const inside = await look({ definition: join(app, 'creds.json'), within: apps }, { now: NOW });
  assert.equal(inside.ok, false);
  assert.ok((inside.diagnostics ?? []).length > 0, inside.failure);
  assert.match(everything(inside), /SECRETV6/);
});

test('within is checked for its form by the look and judged by the host', async (t) => {
  const { apps, app } = folders(t);
  writeFileSync(join(app, 'app.oad.json'), JSON.stringify(CREDS));
  const long = await look({ definition: join(app, 'app.oad.json'), within: `/${'a'.repeat(5000)}` }, { now: NOW });
  assert.equal(long.failure, 'The look could not start: within must be the path of the folder the apps are kept in, at most 4096 characters.');
  const typed = await look({ definition: join(app, 'app.oad.json'), within: 7 as unknown as string }, { now: NOW });
  assert.equal(typed.failure, 'The look could not start: within must be the path of the folder the apps are kept in, at most 4096 characters.');
  const relative = await look({ definition: join(app, 'app.oad.json'), within: 'apps' }, { now: NOW });
  assert.equal(relative.failure, 'within must be the absolute path of a folder, at most 4096 characters.');
  const missing = await look({ definition: join(app, 'app.oad.json'), within: join(apps, 'gone') }, { now: NOW });
  assert.equal(missing.ok, false);
  assert.match(missing.failure ?? '', /^within names .*gone, which does not exist\.$/);
  for (const r of [long, typed, relative, missing]) assert.doesNotMatch(everything(r), /SECRETV/);
});

test('a document that is not an OAD 0.2 definition is named as such, with no diagnostics and nothing of it in the result', async (t) => {
  const { apps, app } = folders(t);
  const documents: [string, unknown][] = [
    ['an array', ['SECRETA1', { oad: '0.2', id: 'SECRETA2' }]],
    ['a string', 'SECRETS1'],
    ['a number', 987654321123],
    ['null', null],
    ['an object without oad', { id: 'SECRETO1', state: { a: { type: 'SECRETO2' } } }],
    ['an object of OAD 0.1', { oad: '0.1', id: 'SECRETW1', state: { a: { type: 'SECRETW2' } } }],
    ['an object whose oad is long', { oad: `SECRETL1${'x'.repeat(20000)}`, id: 'SECRETL2' }],
    ['an object whose oad is an object', { oad: { version: 'SECRETB1' }, id: 'SECRETB2' }],
  ];
  for (const [what, doc] of documents) {
    const path = join(app, 'doc.json');
    writeFileSync(path, JSON.stringify(doc));
    for (const source of [{ definition: path }, { definition: path, within: apps }]) {
      const r = await look(source, { now: NOW });
      assert.equal(r.ok, false, what);
      assert.equal(r.diagnostics, undefined, what);
      assert.equal(r.warnings, undefined, what);
      assert.equal(r.app, undefined, what);
      assert.match(r.failure ?? '', /^The definition file doc\.json (does not hold a definition object|is not an OAD 0\.2 definition: its oad field is not "0\.2")\.$/, `${what}: ${r.failure}`);
      assert.doesNotMatch(everything(r), /SECRET|987654321123|xxxxxxxxxx/, what);
    }
  }
});

test('a file the host would refuse unread is not measured either, so its size is never told', async (t) => {
  const { apps, app, outside } = folders(t);
  const big = 'x'.repeat(3 * 1024 * 1024);
  writeFileSync(join(outside, 'big.json'), big);
  writeFileSync(join(outside, 'big.oad.json'), big);
  writeFileSync(join(app, 'app.oad.json'), JSON.stringify(CREDS));
  // A sample outside the definition's folder: the host's refusal, not its size.
  const sample = await look({ definition: join(app, 'app.oad.json'), sample: join(outside, 'big.json') }, { now: NOW });
  assert.equal(sample.failure, "The sample document big.json lies outside the app's folder, so it was not read.");
  // A definition outside within: the host's refusal, not its size.
  const definition = await look({ definition: join(outside, 'big.oad.json'), within: apps }, { now: NOW });
  assert.equal(definition.failure, 'The definition file big.oad.json lies outside the folder the apps are kept in (within), so it was not opened.');
  // The control: inside, a file that large is refused by its size.
  writeFileSync(join(app, 'big.oad.json'), big);
  const inside = await look({ definition: join(app, 'big.oad.json'), within: apps }, { now: NOW });
  assert.equal(inside.failure, 'The definition file big.oad.json is larger than 2097152 bytes (2 MiB), the most a look reads.');
});
