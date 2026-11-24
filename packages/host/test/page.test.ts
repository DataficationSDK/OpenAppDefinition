import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleScript, codeFromStrings, pageBundle } from '../src/page.ts';
import { HostError } from '../src/errors.ts';

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A folder of modules for one test, removed when it ends. */
function folder(t: TestContext, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

test('the host page is bundled by the same function another package can use', async () => {
  const page = await pageBundle();
  const again = await bundleScript({ entry: join(PACKAGE_DIR, 'src', 'browser', 'main.ts'), base: PACKAGE_DIR });
  assert.equal(again.script, page.script);
  assert.deepEqual(again.needs, page.needs);
  assert.deepEqual(Object.keys(page).sort(), ['needs', 'script']);
  // Each module's share of the script is told, and the shares add up to about its length.
  const total = Object.values(again.inputs).reduce((a, b) => a + b, 0);
  assert.ok(total > page.script.length * 0.9 && total < page.script.length * 1.1, `${total} of ${page.script.length}`);
  assert.ok(Object.keys(again.inputs).some((p) => p.endsWith(join('web', 'src', 'shell.ts'))));
});

test('a second entry is bundled as a classic script when asked, and as a module by default', async (t) => {
  const dir = folder(t, { 'entry.js': "import { word } from './word.js';\nglobalThis.said = word;\nexport const kept = 1;\n", 'word.js': "export const word = 'original';\n" });
  const iife = await bundleScript({ entry: join(dir, 'entry.js'), format: 'iife' });
  assert.match(iife.script, /original/);
  assert.doesNotMatch(iife.script, /\bexport\b/);
  assert.deepEqual(iife.needs, []);
  const esm = await bundleScript({ entry: join(dir, 'entry.js') });
  assert.match(esm.script, /\bexport\b/);
});

test('named modules are replaced with the given text, whose own imports resolve from the module it replaces', async (t) => {
  const dir = folder(t, {
    'entry.js': "import { word } from './word.js';\nglobalThis.said = word;\n",
    'word.js': "export const word = 'original';\n",
    'other.js': "export const other = 'from beside it';\n",
  });
  const out = await bundleScript({ entry: join(dir, 'entry.js'), format: 'iife', replace: { [join(dir, 'word.js')]: "import { other } from './other.js';\nexport const word = 'replaced ' + other;\n" } });
  assert.doesNotMatch(out.script, /original/);
  assert.match(out.script, /replaced/);
  assert.match(out.script, /from beside it/);
});

test('an import of a Node built-in is refused, naming the importer, with a host.build error', async (t) => {
  const dir = folder(t, { 'entry.js': "import './reader.js';\n", 'reader.js': "import { readFileSync } from 'node:fs';\nglobalThis.r = readFileSync;\n" });
  await assert.rejects(bundleScript({ entry: join(dir, 'entry.js') }), (e: unknown) => {
    assert.ok(e instanceof HostError);
    assert.equal(e.code, 'host.build');
    assert.match(e.message, /^The page could not be built: /);
    assert.match(e.message, /the Node built-in "node:fs" would end up in the page \(imported by reader\.js\)/);
    return true;
  });
});

test('code compiled from strings in a bundle is reported', async (t) => {
  const dir = folder(t, { 'entry.js': "globalThis.f = new Function('return 1');\n" });
  const out = await bundleScript({ entry: join(dir, 'entry.js') });
  assert.deepEqual(out.needs, ['the Function constructor']);
  assert.deepEqual(codeFromStrings('const a = 1;'), []);
});
