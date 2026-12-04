/**
 * The three files a page loads by a fixed name (host.js, code-worker.js and
 * quickjs.wasm) are asked for at an address that carries a stamp of their
 * content: `?v=` and the first ten hexadecimal characters of the SHA-256 of
 * the file. Behind a cache that keeps scripts for hours, a page that has a
 * new script can then only ask for the new copy of each.
 *
 * Two builds, as `npm run build` makes them: one as the build script is,
 * and one whose host bundle differs in its bytes and in nothing else (a
 * comment at its top, given by build-variant.ts).
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { HOST_BANNER } from './build-variant-esbuild.ts';
import { pkg } from './helpers.ts';

const NAMES = ['host.js', 'code-worker.js', 'quickjs.wasm'] as const;
type Name = (typeof NAMES)[number];

/** Every mention of one of the three names in a text, with what comes right before and after it; a sourcemap's name (`host.js.map`) is not one. */
const MENTION = /(?<![\w.-])(\.\/)?(host\.js|code-worker\.js|quickjs\.wasm)(?![\w.-])(\?v=([0-9a-zA-Z]*))?/g;

let folder = '';
let plain = '';
let variant = '';

function buildInto(out: string, withVariant: boolean): void {
  const args = [...(withVariant ? ['--import', join(pkg, 'test/build-variant.ts')] : []), 'scripts/build.ts', '--out', out];
  const r = spawnSync(process.execPath, args, { cwd: pkg, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`the build failed: ${r.stderr || r.stdout}`);
}

/** Every file of a folder, by its path inside it. */
function filesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .sort();
}

function stampOf(dir: string, name: Name): string {
  return createHash('sha256').update(readFileSync(join(dir, name))).digest('hex').slice(0, 10);
}

interface Mention {
  file: string;
  name: Name;
  dotSlash: boolean;
  stamp: string | undefined;
}

function mentions(dir: string, file: string): Mention[] {
  const text = readFileSync(join(dir, file), 'utf8');
  return [...text.matchAll(MENTION)].map((m) => ({ file, name: m[2] as Name, dotSlash: m[1] !== undefined, stamp: m[4] }));
}

before(() => {
  folder = mkdtempSync(join(tmpdir(), 'oad-stamp-build-'));
  plain = join(folder, 'plain');
  variant = join(folder, 'variant');
  buildInto(plain, false);
  buildInto(variant, true);
});

after(() => {
  if (folder !== '') rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

for (const which of ['plain', 'variant'] as const) {
  test(`every script of the ${which} build asks for host.js, code-worker.js and quickjs.wasm only with the stamp of the file as it lies in the folder`, () => {
    const dir = which === 'plain' ? plain : variant;
    const stamps = Object.fromEntries(NAMES.map((n) => [n, stampOf(dir, n)])) as Record<Name, string>;
    for (const n of NAMES) assert.match(stamps[n], /^[0-9a-f]{10}$/);
    const scripts = filesOf(dir).filter((f) => f.endsWith('.js'));
    assert.ok(scripts.length >= 8, `the build wrote its scripts (${scripts.join(' ')})`);
    const all = scripts.flatMap((f) => mentions(dir, f));
    for (const m of all) {
      assert.equal(m.stamp, stamps[m.name], `${m.file} asks for ${m.name} with the stamp of its content`);
      if (m.name === 'host.js') assert.ok(m.dotSlash, `${m.file} imports host.js as ./host.js?v=${stamps['host.js']}, the one address every page uses`);
    }
    const where = (name: Name): string[] => [...new Set(all.filter((m) => m.name === name).map((m) => m.file.replace(/-[A-Z0-9]{8}\.js$/, '.js')))].sort();
    // Who asks for each: the pages and the playground's chunks for the host module; the pages that run code and the host's default for the worker; the same pages and the worker's default for the binary.
    assert.deepEqual(where('host.js'), ['gallery.js', 'look.js', 'playground-engine.js', 'playground-full.js', 'playground.js']);
    assert.deepEqual(where('code-worker.js'), ['gallery.js', 'host.js', 'playground-engine.js']);
    assert.deepEqual(where('quickjs.wasm'), ['code-worker.js', 'gallery.js', 'playground-engine.js']);
    // The pages' html loads only its own first script and stylesheets.
    for (const f of filesOf(dir).filter((x) => x.endsWith('.html'))) assert.deepEqual(mentions(dir, f), [], `${f} names none of the three files`);
  });
}

test('the names of the chunks that load host.js follow its bytes, and nothing else of the build changes', () => {
  const a = readFileSync(join(plain, 'host.js'), 'utf8');
  const b = readFileSync(join(variant, 'host.js'), 'utf8');
  assert.notEqual(a, b);
  assert.equal(b.replace(`${HOST_BANNER}\n`, ''), a, 'the two host bundles differ only in the comment at the top of one');
  assert.notEqual(stampOf(plain, 'host.js'), stampOf(variant, 'host.js'));
  for (const n of ['code-worker.js', 'quickjs.wasm'] as const) assert.equal(stampOf(plain, n), stampOf(variant, n), `${n} is the same in both`);

  const scriptsA = filesOf(plain).filter((f) => f.endsWith('.js'));
  const scriptsB = new Set(filesOf(variant).filter((f) => f.endsWith('.js')));
  const hashed = (f: string): boolean => /-[A-Z0-9]{8}\.js$/.test(f);
  const loadsHost = scriptsA.filter((f) => mentions(plain, f).some((m) => m.name === 'host.js'));
  assert.ok(loadsHost.filter(hashed).length >= 2, `chunks with hashed names load host.js (${loadsHost.join(' ')})`);
  for (const f of loadsHost) {
    if (hashed(f)) assert.ok(!scriptsB.has(f), `${f} loads host.js and has another name in the other build`);
    else assert.ok(scriptsB.has(f) && readFileSync(join(variant, f), 'utf8') !== readFileSync(join(plain, f), 'utf8'), `${f}, a fixed name, asks for the other host.js in the other build`);
  }
  assert.equal(scriptsA.length, scriptsB.size, 'both builds wrote as many scripts');

  // Everything that is neither a script nor a sourcemap is the same in both, byte for byte, apart from what lists the scripts' names.
  for (const f of filesOf(plain).filter((x) => !x.endsWith('.js') && !x.endsWith('.map') && x !== 'meta.json' && x !== 'build-report.txt')) {
    assert.ok(readFileSync(join(plain, f)).equals(readFileSync(join(variant, f))), `${f} is the same in both builds`);
  }
});
