/**
 * `oad author --max-included` and `oad look --max-included`: the most apps
 * one app includes in all, drafts and copies its file carries, is a setting
 * of the command, passed to the tool server and kept in the printed entry,
 * and passed to the look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { main } from '../src/index.ts';
import type { AuthoringModule, Io } from '../src/types.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { link } from '../../authoring/test/drafts-parts-fixtures.ts';
import { run, tempDir, writeJson } from './helpers.ts';

test('oad author --max-included passes the setting to the tools, keeps it in the printed entry, refuses a number out of range and is in the help', async () => {
  const given: Record<string, unknown>[] = [];
  const authoring = async (): Promise<AuthoringModule> =>
    ({
      serveAuthoringStdio: async (options: Record<string, unknown>) => {
        given.push(options);
        return { close: async () => {}, closed: Promise.resolve() };
      },
    }) as unknown as AuthoringModule;
  let err = '';
  const io = (): Io => ({ stdout: () => {}, stderr: (s: string) => (err += s), stdin: Readable.from([]), cwd: '/var', isTTY: {}, env: { HOME: '/home/someone' }, authoring });
  for (const [value, expected] of [['0', 0], ['2', 2], ['1024', 1024], ['016', 16]] as const) {
    assert.equal(await main(['author', '--max-included', value, '--drafts', 'd'], io()), 0, value);
    assert.equal(given[given.length - 1]!['maxIncluded'], expected, value);
  }
  assert.equal(await main(['author', '--drafts', 'd'], io()), 0);
  assert.equal('maxIncluded' in given[given.length - 1]!, false);
  const served = given.length;
  for (const bad of ['1025', '-1', '2.5', '16apps', '99999']) {
    err = '';
    assert.equal(await main(['author', `--max-included=${bad}`, '--drafts', 'd'], io()), 2, bad);
    assert.match(err, /--max-included must be a whole number from 0 to 1024/, bad);
  }
  assert.equal(given.length, served);
  const printed = await run(['author', '--print-config', '--max-included', '32', '--drafts', 'my-drafts'], { cwd: '/var' });
  assert.deepEqual((JSON.parse(printed.stdout) as { mcpServers: { 'oad-author': { args: string[] } } }).mcpServers['oad-author'].args.slice(1), ['author', '--drafts', '/var/my-drafts', '--max-included', '32']);
  const help = (await run(['help', 'author'])).stdout;
  assert.match(help, /\n {2}--max-included <n> {6}the most apps one app includes in all, counting the\n {26}parts of its parts once each, whether they are\n {26}drafts or copies its file carries, from 0 to 1024\n {26}\(default 16\)\n/);
  assert.match(help, /undo_change, unpack_app and read_use_report/);
});

test('oad look --max-included passes the setting to the look: an app with 3 parts is refused under 2, in words that say the number in force, and opens under 3; values out of range are refused; the help names it', async (t) => {
  const { dir, done } = tempDir();
  t.after(done);
  // One file that carries its three parts, so that it opens alone.
  const three = link('com.example.three') as Record<string, unknown> & { uses: { definitions?: Record<string, unknown> }; parts?: Record<string, unknown> };
  three.uses.definitions = {};
  three.parts = {};
  for (let i = 1; i <= 3; i++) {
    three.uses.definitions[`p${i}`] = { id: `com.example.piece${i}`, version: '^1.0.0' };
    three.parts[`p${i}`] = { definition: `p${i}` };
  }
  const file = join(dir, 'three.oad.json');
  writeJson(file, { ...three, included: [1, 2, 3].map((i) => link(`com.example.piece${i}`)) });
  const under2 = await run(['look', file, '--no-sample', '--max-included', '2']);
  assert.equal(under2.code, 1);
  assert.equal(under2.stdout, 'not opened: The definition file three.oad.json carries 3 apps in included, 1 more than the 2 this host takes (the setting maxIncluded is 2, and --max-included raises it).\n');
  // The same parts as files of a folder the look searches.
  const apart = join(dir, 'apart');
  mkdirSync(apart);
  writeJson(join(apart, 'three.oad.json'), three);
  for (let i = 1; i <= 3; i++) writeJson(join(apart, `piece${i}.oad.json`), link(`com.example.piece${i}`));
  const found2 = await run(['look', join(apart, 'three.oad.json'), '--no-sample', '--max-included', '2']);
  assert.equal(found2.code, 1);
  assert.equal(found2.stdout, 'not opened: The app three.oad.json includes 3 apps in all, counting the parts of its parts once each, 1 more than the 2 this host takes (the setting maxIncluded is 2, and --max-included raises it).\n');
  const found3 = await run(['look', join(apart, 'three.oad.json'), '--no-sample', '--max-included', '3']);
  assert.equal(found3.code, 0, found3.stdout.slice(0, 600));
  const under3 = await run(['look', file, '--no-sample', '--max-included=3']);
  assert.equal(under3.code, 0, under3.stdout.slice(0, 600));
  assert.match(under3.stdout, /^app com\.example\.three 1\.0\.0 /);
  for (const bad of ['1025', '-1', '2.5', '3apps']) {
    const r = await run(['look', file, `--max-included=${bad}`]);
    assert.equal(r.code, 2, bad);
    assert.match(r.stderr, /--max-included must be a whole number from 0 to 1024/, bad);
  }
  const help = (await run(['help', 'look'])).stdout;
  assert.match(help, /\n {2}--max-included <n> {6}the most apps the app may include in all, counting\n {26}the parts of its parts once each, carried in the\n {26}file or found \(0 to 1024, default 16\)\n/);
});
