/** The launcher: the plain JavaScript file the `oad` command starts from, which checks the Node version first. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeRunsCommand, nodeVersionProblem } from '../bin/node-version.js';
import { repo } from './helpers.ts';

const cli = join(repo, 'packages', 'cli');
const launcher = join(cli, 'bin', 'oad.js');

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the launcher with this Node, ended after a minute at most. */
function runLauncher(args: string[], nodeArgs: string[] = []): Promise<Ran> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, launcher, ...args], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    const killer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(killer);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

/** A module, given to `--import`, that makes this Node report another version. */
function posingAs(version: string): string[] {
  const source = `Object.defineProperty(process, 'versions', { value: { ...process.versions, node: ${JSON.stringify(version)} } });`;
  return ['--import', `data:text/javascript,${encodeURIComponent(source)}`];
}

test('the launcher runs the command on Node 24.3 and later and on nothing it cannot read as a version', () => {
  const cases: Array<[string, boolean]> = [
    ['18.19.0', false],
    ['22.12.0', false],
    ['24.2.9', false],
    ['24.3.0', true],
    ['25.0.0', true],
    ['v24.3.1', true],
    ['100.0.0', true],
    ['not a version', false],
    ['', false],
  ];
  for (const [version, runs] of cases) assert.equal(nodeRunsCommand(version), runs, version);
  assert.equal(nodeVersionProblem('18.19.0'), 'oad needs Node 24.3 or later (this is 18.19.0).');
  assert.equal(nodeVersionProblem('22.12.0'), 'oad needs Node 24.3 or later (this is 22.12.0).');
  assert.equal(nodeVersionProblem('24.2.9'), 'oad needs Node 24.3 or later (this is 24.2.9).');
  assert.equal(nodeVersionProblem('not a version'), 'oad needs Node 24.3 or later (this is not a version).');
  assert.equal(nodeVersionProblem('24.3.0'), undefined);
  assert.equal(nodeVersionProblem('25.0.0'), undefined);
});

test('the package names the launcher as its command, and the launcher can be run directly', () => {
  const pkg = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')) as { bin: Record<string, string> };
  assert.equal(join(cli, pkg.bin['oad']!), launcher);
  assert.match(readFileSync(launcher, 'utf8'), /^#!\/usr\/bin\/env node\n/);
});

test('the real command runs through the launcher', async () => {
  const help = await runLauncher(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^oad: check, explain, edit and run Open App Definition apps\n/);
  const file = join('examples', 'trip-savings', 'trip-savings.oad.json');
  const valid = await runLauncher(['validate', file]);
  assert.equal(valid.code, 0, valid.stderr);
  assert.match(valid.stdout, /trip-savings\.oad\.json/);
  const unknown = await runLauncher(['no-such-command']);
  assert.equal(unknown.code, 2);
});

test('on an older Node the launcher prints one line to standard error, exits with 1 and loads nothing more', async () => {
  for (const version of ['18.19.0', '24.2.9']) {
    const r = await runLauncher(['validate', join('examples', 'trip-savings', 'trip-savings.oad.json')], posingAs(version));
    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `oad needs Node 24.3 or later (this is ${version}).\n`);
  }
});
