/**
 * `oad author --max-included`: the most apps one app includes in all, drafts
 * and copies its file carries, is a setting of the command, passed to the
 * tool server and kept in the printed entry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { main } from '../src/index.ts';
import type { AuthoringModule, Io } from '../src/types.ts';
import { run } from './helpers.ts';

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
