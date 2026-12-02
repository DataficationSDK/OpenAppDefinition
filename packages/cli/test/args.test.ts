import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, UsageError, version } from '../src/index.ts';
import { repo, run } from './helpers.ts';

const EM_DASH = new RegExp(String.fromCodePoint(0x2014));

const SPECS = { help: {}, json: {}, out: { value: true }, registry: { value: true, repeat: true }, patch: { value: true } };

test('both --name=value and --name value are accepted', () => {
  const a = parseArgs(['--out=x.json', 'file'], SPECS);
  const b = parseArgs(['--out', 'x.json', 'file'], SPECS);
  assert.deepEqual(a.values.get('out'), ['x.json']);
  assert.deepEqual(b.values.get('out'), ['x.json']);
  assert.deepEqual(a.positionals, ['file']);
  assert.deepEqual(b.positionals, ['file']);
});

test('unknown options, missing values and flags with values are usage errors', () => {
  assert.throws(() => parseArgs(['--nope'], SPECS), UsageError);
  assert.throws(() => parseArgs(['-x'], SPECS), UsageError);
  assert.throws(() => parseArgs(['--out'], SPECS), /needs a value/);
  assert.throws(() => parseArgs(['--out='], SPECS), /needs a value/);
  assert.throws(() => parseArgs(['--json=yes'], SPECS), /does not take a value/);
  assert.throws(() => parseArgs(['--=x'], SPECS), /malformed/);
});

test('a value that looks like an option is not taken as the value', () => {
  assert.throws(() => parseArgs(['--out', '--json'], SPECS), /needs a value.*--out=VALUE/);
  assert.throws(() => parseArgs(['--out', '-x'], SPECS), /needs a value/);
  assert.deepEqual(parseArgs(['--out=--json'], SPECS).values.get('out'), ['--json']);
  assert.deepEqual(parseArgs(['--patch', '-'], SPECS).values.get('patch'), ['-']);
});

test('only repeatable options may be repeated', () => {
  assert.throws(() => parseArgs(['--out', 'a', '--out', 'b'], SPECS), /more than once/);
  assert.throws(() => parseArgs(['--json', '--json'], SPECS), /more than once/);
  assert.deepEqual(parseArgs(['--registry', 'a', '--registry=b'], SPECS).values.get('registry'), ['a', 'b']);
});

test('-- ends the options', () => {
  const parsed = parseArgs(['--json', '--', '--out', '-h'], SPECS);
  assert.ok(parsed.flags.has('json'));
  assert.deepEqual(parsed.positionals, ['--out', '-h']);
});

test('option names are not guessed from prefixes or other spellings', () => {
  assert.throws(() => parseArgs(['--js'], SPECS), /unknown option --js/);
  assert.throws(() => parseArgs(['--JSON'], SPECS), /unknown option --JSON/);
});

test('oad --version prints the package version', async () => {
  const manifest = JSON.parse(readFileSync(join(repo, 'packages/cli/package.json'), 'utf8')) as { version: string };
  assert.equal(version(), manifest.version);
  const r = await run(['--version']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `${manifest.version}\n`);
});

test('oad --help lists every command and the exit statuses', async () => {
  const r = await run(['--help']);
  assert.equal(r.code, 0);
  for (const command of ['validate', 'explain', 'diff', 'manifest', 'digest', 'patch', 'undo', 'asset', 'run', 'serve-mcp', 'approve']) {
    assert.match(r.stdout, new RegExp(`^  ${command}\\b`, 'm'), command);
  }
  for (const code of ['0', '1', '2', '3']) assert.match(r.stdout, new RegExp(`^  ${code}  `, 'm'));
  assert.doesNotMatch(r.stdout, EM_DASH, 'no em dashes');
});

const COMMANDS = ['validate', 'explain', 'diff', 'manifest', 'digest', 'patch', 'undo', 'asset', 'run', 'serve-mcp', 'approve'];

for (const command of COMMANDS) {
  test(`oad ${command} --help, -h and oad help ${command} print the same help`, async () => {
    const a = await run([command, '--help']);
    const b = await run([command, '-h']);
    const c = await run(['help', command]);
    assert.equal(a.code, 0);
    assert.match(a.stdout, new RegExp(`^Usage: oad ${command}\\b`));
    assert.match(a.stdout, /Exit status:/);
    assert.equal(b.stdout, a.stdout);
    assert.equal(c.stdout, a.stdout);
    assert.equal(a.stderr, '');
    assert.doesNotMatch(a.stdout, EM_DASH, 'no em dashes');
  });
}

test('the help of each command documents every option it accepts', async () => {
  const specs = await import('../src/commands/validate.ts').then((m) => ({ validate: m.VALIDATE_OPTIONS }));
  const inspect = await import('../src/commands/inspect.ts');
  const patch = await import('../src/commands/patch.ts');
  const host = await import('../src/commands/host.ts');
  const asset = await import('../src/commands/asset.ts');
  const pack = await import('../src/commands/pack.ts');
  const all: Record<string, Record<string, unknown>> = {
    ...specs,
    explain: inspect.EXPLAIN_OPTIONS,
    diff: inspect.DIFF_OPTIONS,
    manifest: inspect.MANIFEST_OPTIONS,
    digest: inspect.DIGEST_OPTIONS,
    patch: patch.PATCH_OPTIONS,
    undo: patch.UNDO_OPTIONS,
    run: host.RUN_OPTIONS,
    'serve-mcp': host.SERVE_MCP_OPTIONS,
    approve: host.APPROVE_OPTIONS,
    asset: asset.ASSET_OPTIONS,
    pack: pack.PACK_OPTIONS,
    unpack: pack.UNPACK_OPTIONS,
  };
  for (const [command, options] of Object.entries(all)) {
    const help = (await run([command, '--help'])).stdout;
    for (const name of Object.keys(options)) assert.match(help, new RegExp(`--${name}\\b`), `${command} --${name}`);
  }
});

test('usage errors exit with status 2 and point to the help', async () => {
  const cases: string[][] = [[], ['frobnicate'], ['--frob'], ['validate'], ['validate', '--nope', 'x'], ['diff', 'a'], ['explain', 'a', 'b'], ['help', 'nope'], ['explain', 'x', '--format', 'html']];
  for (const argv of cases) {
    const r = await run(argv);
    assert.equal(r.code, 2, argv.join(' '));
    assert.equal(r.stdout, '', argv.join(' '));
    assert.ok(r.stderr.length > 0);
  }
  const r = await run(['validate', '--nope', 'x']);
  assert.match(r.stderr, /unknown option --nope/);
  assert.match(r.stderr, /oad validate --help/);
});

test('a missing file is a usage error', async () => {
  for (const command of ['validate', 'explain', 'manifest', 'digest']) {
    const r = await run([command, 'no/such/file.oad.json']);
    assert.equal(r.code, 2, command);
    assert.match(r.stderr, /no such file/, command);
  }
});
