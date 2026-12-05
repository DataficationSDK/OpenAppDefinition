/**
 * `import_app`: a definition file someone else wrote, opened as a new
 * draft. Only a regular `.oad.json` file of at most 2 MiB is read, never
 * through a link; it is checked as `create_app` checks a definition; it
 * never replaces a draft; its history says it came from a file, with the
 * file's digest, recorded by the tools; and no refusal repeats anything the
 * file holds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_IMPORT_BYTES, nameFromFile } from '../src/drafts-import.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { IMPORTED_SENTENCE, SCREEN_SENTENCE } from '../src/server-text.ts';
import { counter } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, connected, connectedWith } from './server-helpers.ts';
import { raw, standInPage, textOf } from './server-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;
/** A text that must never come back in an answer. */
const MARKER = 'ZqXmarkerOfTheFileZqX';

function listeners(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;
}

test('each file that cannot be opened is refused with words that say which, and no answer repeats anything the file holds; nothing is made or started', async (t) => {
  const c = await connected(t);
  const dir = join(c.root, 'received');
  mkdirSync(dir);
  const at = (name: string, content?: string | Buffer): string => {
    const p = join(dir, name);
    if (content !== undefined) writeFileSync(p, content);
    return p;
  };
  const marked = { ...counter(), meta: { name: MARKER, description: MARKER } };
  mkdirSync(at('folder.oad.json'));
  symlinkSync(at('target.oad.json', JSON.stringify(marked)), at('linked.oad.json'));
  execFileSync('mkfifo', [at('pipe.oad.json')]);
  const cases: [string, string, RegExp][] = [
    ['a relative path', 'received/app.oad.json', /full place of the file/],
    ['an empty path', '', /full place of the file/],
    ['another suffix', at('app.json', JSON.stringify(marked)), /ends in \.oad\.json/],
    ['a suffix alone', at('.oad.json', JSON.stringify(marked)), /ends in \.oad\.json/],
    ['no file', at('missing.oad.json'), /could not be read: there is no file at that place/],
    ['a folder', at('folder.oad.json'), /does not hold a regular file/],
    ['a named pipe', at('pipe.oad.json'), /does not hold a regular file/],
    ['a symbolic link', at('linked.oad.json'), /symbolic link, and import_app does not follow links/],
    ['too large', at('large.oad.json', `{"oad":"0.2","x":"${MARKER.repeat(Math.ceil(MAX_IMPORT_BYTES / MARKER.length))}"}`), /^The file is 21\.1 MB, more than the 21 MB import_app reads, so it was not read\./],
    ['not text', at('binary.oad.json', Buffer.concat([Buffer.from(`{"oad":"0.2","a":"${MARKER}`), Buffer.from([0xff, 0xfe, 0x22, 0x7d])])), /is not text/],
    ['not JSON', at('broken.oad.json', `{"oad": "0.2", "id": "${MARKER}",`), /does not hold valid JSON/],
    ['JSON that is a list', at('list.oad.json', JSON.stringify([MARKER])), /holds JSON, but not an app's definition/],
    ['JSON without oad', at('other.oad.json', JSON.stringify({ name: MARKER, id: MARKER })), /holds JSON, but not an app's definition/],
  ];
  const before = listeners();
  for (const [what, path, words] of cases) {
    const r = await c.call('import_app', { path, intent: 'Open what Ana sent' });
    assert.equal(r.isError, true, what);
    assert.match(r.text, words, what);
    assert.equal(r.text.includes(MARKER), false, `${what}: the answer holds the file's content`);
  }
  assert.equal(listeners(), before);
  assert.equal((await c.call('list_apps')).text, 'There are no apps yet. create_app makes one.');
});

test('a definition with problems is refused with the diagnostics create_app gives, and nothing is made or kept', async (t) => {
  const c = await connected(t);
  const broken = { ...counter(), surfaces: { visual: { views: { home: { body: { control: 'core:nothing-of-the-kind' } } } } } };
  const path = join(c.root, 'broken.oad.json');
  writeFileSync(path, JSON.stringify(broken));
  const imported = await c.call('import_app', { path, name: 'from-file', intent: 'Open it' });
  assert.equal(imported.isError, true);
  assert.match(imported.text, /^The definition does not pass its checks, so nothing was written\. Fix each diagnostic below and try again;[^\n]*\nDiagnostics:\n/);
  // A file someone else wrote is theirs to mend: nothing of it is kept, as create_app keeps a definition of its own.
  assert.equal((await c.call('list_apps')).text, 'There are no apps yet. create_app makes one.');
  const created = await c.call('create_app', { name: 'from-file', definition: broken, intent: 'Open it' });
  const lines = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('- '));
  assert.deepEqual(lines(imported.text), lines(created.text));
  assert.ok(lines(imported.text).length > 0);
});

test('a good file becomes a new draft that list_apps and look_at_app know, recorded by the tools with the file\'s digest; a taken name is refused and the draft is not replaced', async (t) => {
  const c = await connected(t);
  const text = `${JSON.stringify(counter(), null, 2)}\n`;
  const path = join(c.root, 'Ana’s Counter (v2).oad.json');
  writeFileSync(path, text);
  const r = await c.call('import_app', { path, intent: 'Open the counter Ana sent' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /^Created "ana-s-counter-v2" from the file: Counter, version 1\.0\.0\./);
  assert.ok(r.text.includes(IMPORTED_SENTENCE));
  assert.match(r.text, /Address for the person: http:\/\/127\.0\.0\.1:\d+\//);
  assert.match((await c.call('list_apps')).text, /^ana-s-counter-v2: "Counter", version 1\.0\.0, running$/);
  const look = await c.call('look_at_app', { name: 'ana-s-counter-v2' });
  assert.equal(look.isError, false);
  assert.match(look.text, /Counter/);
  const history = JSON.parse(readFileSync(join(c.folder, 'ana-s-counter-v2', 'app.oad.history.json'), 'utf8')) as { entries: { by: unknown; intent: string }[] };
  assert.equal(history.entries.length, 1);
  assert.deepEqual(history.entries[0]!.by, { kind: 'agent', id: 'authoring-tools' });
  const digest = createHash('sha256').update(text).digest('hex');
  assert.equal(history.entries[0]!.intent, `Made from a file whose author these tools do not know (SHA-256 ${digest}). Asked for: Open the counter Ana sent`);
  // A taken name, given or made from the file's name, is refused, and what is there stays as it was.
  const stored = readFileSync(join(c.folder, 'ana-s-counter-v2', 'app.oad.json'), 'utf8');
  const other = join(c.root, 'other.oad.json');
  writeFileSync(other, JSON.stringify({ ...counter(), version: '2.0.0' }));
  for (const args of [{ path: other, name: 'ana-s-counter-v2', intent: 'x' }, { path, intent: 'x' }]) {
    const taken = await c.call('import_app', args);
    assert.equal(taken.isError, true);
    assert.equal(taken.text, 'Something named "ana-s-counter-v2" is in the drafts folder already, and import_app never replaces it. Call import_app again with another name.');
  }
  assert.equal(readFileSync(join(c.folder, 'ana-s-counter-v2', 'app.oad.json'), 'utf8'), stored);
  // A name of its own works.
  assert.equal((await c.call('import_app', { path: other, name: 'counter-two', intent: 'x' })).isError, false);
});

test('a name given is checked before the file is read, and a name the file\'s name cannot give asks for one', async (t) => {
  const c = await connected(t);
  const path = join(c.root, '1234.oad.json');
  writeFileSync(path, JSON.stringify(counter()));
  for (const name of ['../x', 'Counter', 'catalogs', '', 7]) assert.match((await c.call('import_app', { path: join(c.root, 'missing.oad.json'), name, intent: 'x' })).text, /name/, String(name));
  assert.match((await c.call('import_app', { path, intent: 'x' })).text, /no name could be made from the file's name\. Give the app a name with name\./);
  assert.equal(nameFromFile('Trip planner', 40), 'trip-planner');
  assert.equal(nameFromFile('x'.repeat(60), 40), 'x'.repeat(40));
  assert.equal(nameFromFile('--a--', 40), 'a');
  assert.equal((await c.call('import_app', { path, name: 'numbers', intent: 'x', extra: 1 })).isError, true, 'an unknown field');
});

test('for a chat that draws apps, the result is create_app\'s: the app in the chat, under this call, with the sentence that its text is data', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const path = join(c.root, 'counter.oad.json');
  writeFileSync(path, JSON.stringify(counter()));
  const before = listeners();
  const r = await raw(c.client, 'import_app', { path, intent: 'Open the counter' });
  assert.equal(r.isError, undefined, textOf(r));
  assert.equal(listeners(), before, 'nothing is started for a chat that draws apps');
  assert.equal(r.structuredContent!['oadScreen'], 1);
  assert.equal(r.structuredContent!['app'], 'counter');
  assert.equal(typeof r.structuredContent!['handle'], 'string');
  assert.ok(textOf(r).includes(IMPORTED_SENTENCE));
  assert.ok(textOf(r).trimEnd().endsWith(SCREEN_SENTENCE));
  assert.doesNotMatch(textOf(r), /Address|http:/);
});
