/**
 * `oad author --max-acts` and `oad look --max-acts`: the most acts one look
 * does is a setting of the command, passed to the tool server and kept in
 * the printed entry, and passed to the look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { MAX_ACTS_CEILING as AUTHORING_CEILING } from '@openappdefinition/authoring';
import { main } from '../src/index.ts';
import { MAX_ACTS_CEILING } from '../src/commands/author.ts';
import type { AuthoringModule, Io } from '../src/types.ts';
import { run, tempDir, writeJson } from './helpers.ts';

test('the command line takes the ceiling of the authoring package', () => {
  assert.equal(MAX_ACTS_CEILING, AUTHORING_CEILING);
});

test('oad author --max-acts passes the setting to the tools, keeps it in the printed entry, refuses a number out of range and is in the help', async () => {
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
  for (const [value, expected] of [['1', 1], ['3', 3], ['150', 150], ['1000', 1000], ['0100', 100]] as const) {
    assert.equal(await main(['author', '--max-acts', value, '--drafts', 'd'], io()), 0, value);
    assert.equal(given[given.length - 1]!['maxActs'], expected, value);
  }
  assert.equal(await main(['author', '--drafts', 'd'], io()), 0);
  assert.equal('maxActs' in given[given.length - 1]!, false);
  const served = given.length;
  for (const bad of ['0', '1001', '-1', '2.5', '40acts', '99999']) {
    err = '';
    assert.equal(await main(['author', `--max-acts=${bad}`, '--drafts', 'd'], io()), 2, bad);
    assert.match(err, /--max-acts must be a whole number from 1 to 1000/, bad);
  }
  assert.equal(given.length, served);
  const printed = await run(['author', '--print-config', '--max-acts', '250', '--drafts', 'my-drafts'], { cwd: '/var' });
  assert.deepEqual((JSON.parse(printed.stdout) as { mcpServers: { 'oad-author': { args: string[] } } }).mcpServers['oad-author'].args.slice(1), ['author', '--drafts', '/var/my-drafts', '--max-acts', '250']);
  const help = (await run(['help', 'author'])).stdout;
  assert.match(help, /\n {2}--max-acts <n> {10}the most acts one look_at_app does, from 1 to 1000\n {26}\(default 100\); each look starts from the app's\n {26}first state and keeps its own time limit\n/);
});

test('oad look --max-acts passes the setting to the look: acts beyond it are not tried, with a note that names the option; values out of range are refused; the help names it', async (t) => {
  const { dir, done } = tempDir();
  t.after(done);
  const file = join(dir, 'tally.oad.json');
  writeJson(file, {
    oad: '0.2',
    id: 'com.example.tally',
    version: '1.0.0',
    meta: { name: 'Tally', description: 'Counts presses.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: { count: { type: 'number', initial: 0, description: 'How many.' } },
    actions: { addOne: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Tally', body: { control: 'core:button', props: { label: 'Add one' }, on: { press: { run: 'addOne' } } } } } } },
  });
  const three = await run(['look', file, '--no-sample', '--max-acts', '3', '--press', 'Add one', '--press', 'Add one', '--press', 'Add one', '--press', 'Add one']);
  assert.equal(three.code, 0, three.stdout.slice(0, 600));
  assert.match(three.stdout, /\nscreen 4: press "Add one"\n/);
  assert.doesNotMatch(three.stdout, /\nscreen 5:/);
  assert.match(three.stdout, /a look does at most 3 acts \(the setting maxActs is 3, and --max-acts raises it\), so the last act of the 4 given was not tried/);
  const all = await run(['look', file, '--no-sample', '--max-acts=4', '--press', 'Add one', '--press', 'Add one', '--press', 'Add one', '--press', 'Add one']);
  assert.match(all.stdout, /\nscreen 5: press "Add one"\n/);
  assert.doesNotMatch(all.stdout, /a look does at most/);
  for (const bad of ['0', '1001', '2.5', '3acts']) {
    const r = await run(['look', file, `--max-acts=${bad}`]);
    assert.equal(r.code, 2, bad);
    assert.match(r.stderr, /--max-acts must be a whole number from 1 to 1000/, bad);
  }
  const help = (await run(['help', 'look'])).stdout;
  assert.match(help, /\n {2}--max-acts <n> {10}the most acts the look does, from 1 to 1000 \(default\n {26}100\); acts beyond it are not tried, with a note\n/);
});
