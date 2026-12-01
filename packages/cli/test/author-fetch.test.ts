/**
 * `oad author --no-fetch`, `--fetch-hosts` and `--fetch-user-agent`: how
 * add_asset fetches a picture from the web is a setting of the command,
 * passed to the tool server, kept in the printed entry and in the help.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { main } from '../src/index.ts';
import type { AuthoringModule, Io } from '../src/types.ts';
import { run } from './helpers.ts';

function recorder(): { given: Record<string, unknown>[]; io: () => Io; err: () => string } {
  const given: Record<string, unknown>[] = [];
  let err = '';
  const authoring = async (): Promise<AuthoringModule> =>
    ({
      serveAuthoringStdio: async (options: Record<string, unknown>) => {
        given.push(options);
        return { close: async () => {}, closed: Promise.resolve() };
      },
    }) as unknown as AuthoringModule;
  return { given, err: () => err, io: () => ({ stdout: () => {}, stderr: (s: string) => (err += s), stdin: Readable.from([]), cwd: '/var', isTTY: {}, env: { HOME: '/home/someone' }, authoring }) };
}

test('oad author passes the settings of fetching to the tools, and leaves them out when they are not given', async () => {
  const r = recorder();
  assert.equal(await main(['author', '--drafts', 'd', '--no-fetch'], r.io()), 0);
  assert.equal(await main(['author', '--drafts', 'd', '--fetch-hosts', 'images.example.org, .pictures.example.net', '--fetch-user-agent', 'Trip planner (+https://example.org/contact)'], r.io()), 0);
  assert.equal(await main(['author', '--drafts', 'd', '--fetch-hosts', 'any'], r.io()), 0);
  assert.equal(await main(['author', '--drafts', 'd'], r.io()), 0);
  assert.equal(r.given[0]!['fetch'], false);
  assert.deepEqual(r.given[1]!['fetchHosts'], ['images.example.org', '.pictures.example.net']);
  assert.equal(r.given[1]!['fetchUserAgent'], 'Trip planner (+https://example.org/contact)');
  assert.equal('fetch' in r.given[1]!, false);
  assert.equal(r.given[2]!['fetchHosts'], 'any');
  for (const key of ['fetch', 'fetchHosts', 'fetchUserAgent']) assert.equal(key in r.given[3]!, false, key);
});

test('oad author refuses a list of hosts or a User-Agent it cannot take', async () => {
  const r = recorder();
  for (const bad of ['images.example.org,', 'https://images.example.org', 'images example.org', 'a/b']) {
    assert.equal(await main(['author', '--drafts', 'd', '--fetch-hosts', bad], r.io()), 2, bad);
    assert.match(r.err(), /--fetch-hosts must be any, or host names separated by commas, such as upload\.wikimedia\.org,images\.example\.org \(a name that starts with a dot takes every host under it\), at most 1000/);
  }
  assert.equal(await main(['author', '--drafts', 'd', '--fetch-user-agent', 'line\nbreak'], r.io()), 2);
  assert.match(r.err(), /--fetch-user-agent must be 1 to 200 characters from space to tilde/);
  assert.equal(await main(['author', '--drafts', 'd', '--fetch-user-agent', 'x'.repeat(201)], r.io()), 2);
  assert.equal(r.given.length, 0);
});

test('oad author keeps the settings of fetching in the printed entry and says them in its help', async () => {
  const printed = await run(['author', '--print-config', '--drafts', 'my-drafts', '--no-fetch', '--fetch-hosts', 'images.example.org,.example.net', '--fetch-user-agent', 'Planner 1.0'], { cwd: '/var' });
  assert.deepEqual((JSON.parse(printed.stdout) as { mcpServers: { 'oad-author': { args: string[] } } }).mcpServers['oad-author'].args.slice(1), ['author', '--drafts', '/var/my-drafts', '--no-fetch', '--fetch-hosts', 'images.example.org,.example.net', '--fetch-user-agent', 'Planner 1.0']);
  const help = (await run(['help', 'author'])).stdout;
  assert.match(help, /\n {2}--no-fetch {14}add_asset fetches no picture from the web; a\n/);
  assert.match(help, /\n {2}--fetch-hosts <a,b,\.\.\.\|any>\n {26}the hosts add_asset fetches pictures from, separated\n/);
  assert.match(help, /upload\.wikimedia\.org, thumb\.wikimedia\.org,\n {26}images\.unsplash\.com, images\.pexels\.com and\n {26}cdn\.pixabay\.com/);
  assert.match(help, /\n {2}--fetch-user-agent <text>\n {26}the User-Agent a fetch sends in place of the tools'\n {26}own\n/);
});
