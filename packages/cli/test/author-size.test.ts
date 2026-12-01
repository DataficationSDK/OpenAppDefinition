/**
 * `oad author --max-definition-bytes`: the largest definition the tools
 * take is a setting of the command, passed to the tool server and kept in
 * the printed entry. And the commands read a file of an app at the size
 * every host accepts, written with indentation, with its pictures.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { readCapped } from '../src/files.ts';
import { main } from '../src/index.ts';
import type { AuthoringModule, Io } from '../src/types.ts';
import { run, tempDir } from './helpers.ts';

test('oad author --max-definition-bytes passes the limit to the tools, keeps it in the printed entry, refuses a number out of range and is in the help', async () => {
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
  assert.equal(await main(['author', '--max-definition-bytes', '5242880', '--drafts', 'd'], io()), 0);
  assert.equal(await main(['author', '--drafts', 'd'], io()), 0);
  assert.equal(given[0]!['maxDefinitionBytes'], 5_242_880);
  assert.equal('maxDefinitionBytes' in given[1]!, false);
  for (const bad of ['1023', '1073741825', '2.5', '2621440B']) {
    err = '';
    assert.equal(await main(['author', '--max-definition-bytes', bad, '--drafts', 'd'], io()), 2, bad);
    assert.match(err, /--max-definition-bytes must be a whole number of bytes from 1024 to 1073741824/, bad);
  }
  assert.equal(given.length, 2);
  const printed = await run(['author', '--print-config', '--max-definition-bytes', '1048576', '--drafts', 'my-drafts'], { cwd: '/var' });
  assert.deepEqual((JSON.parse(printed.stdout) as { mcpServers: { 'oad-author': { args: string[] } } }).mcpServers['oad-author'].args.slice(1), ['author', '--drafts', '/var/my-drafts', '--max-definition-bytes', '1048576']);
  const help = (await run(['help', 'author'])).stdout;
  assert.match(help, /\n {2}--max-definition-bytes <n>\n {26}the largest app definition the tools take, in bytes\n {26}as compact JSON \(default 2621440, 2\.5 MB, the size\n {26}every host accepts\); a lower number refuses more\n/);
});

test('a file of an app at the floor, 2.5 MiB written with indentation with 2.5 MiB of pictures, is read by the commands; past 16 MiB a file is refused with its size and the limit', async () => {
  const { dir, done } = tempDir();
  try {
    const app = { oad: '0.2', id: 'com.example.floor', version: '1.0.0', meta: { name: 'Floor', description: 'd'.repeat(2_621_440 - 120) } };
    const picture = Buffer.alloc(786_432, 7).toString('base64');
    const assets = { a: { mediaType: 'image/png', data: picture }, b: { mediaType: 'image/png', data: picture }, c: { mediaType: 'image/png', data: picture.slice(0, 524_288) } };
    const file = join(dir, 'floor.oad.json');
    const text = JSON.stringify({ ...app, assets }, null, 2);
    writeFileSync(file, text);
    assert.ok(text.length > 5 * 1024 * 1024);
    assert.equal((await readCapped(file)).length, Buffer.byteLength(text));
    const huge = join(dir, 'huge.oad.json');
    writeFileSync(huge, ' '.repeat(16 * 1024 * 1024 + 1));
    await assert.rejects(readCapped(huge, 'huge.oad.json'), { message: 'huge.oad.json: 16.1 MB, larger than the limit of 16 MB' });
  } finally {
    done();
  }
});
