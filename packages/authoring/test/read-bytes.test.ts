/**
 * `readFileBytes`: only a regular file named by a full path, at most the
 * limit, a link followed once; the same bounds on paths as `import_app`; and
 * no file handle left open after any outcome, which each test shows by
 * counting the open file descriptors of this process before and after.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_IMPORT_PATH } from '../src/drafts-import.ts';
import { readFileBytes } from '../src/read-bytes.ts';
import type { BytesResult } from '../src/bytes-result.ts';

const dir = mkdtempSync(join(tmpdir(), 'read-bytes-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const LIMIT = 1000;
const ENDINGS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];
/** Endings that take the devices, which have no picture name. */
const DEVICES = ['null', 'zero', 'random'];

function openDescriptors(): number {
  return readdirSync('/dev/fd').length;
}

/** Reads `path` and shows no descriptor was left open. */
async function readLeavingNothing(path: unknown, max = LIMIT, endings: readonly string[] = ENDINGS): Promise<BytesResult> {
  const before = openDescriptors();
  const result = await readFileBytes(path, max, endings);
  assert.equal(openDescriptors(), before, `no file descriptor is left open after reading ${String(path)}`);
  return result;
}

function refusedWith(result: BytesResult, code: string): asserts result is Extract<BytesResult, { ok: false }> {
  assert.equal(result.ok, false, 'refused');
  if (!result.ok) assert.equal(result.code, code, result.message);
}

function file(name: string, size: number): string {
  const at = join(dir, name);
  writeFileSync(at, Buffer.alloc(size, 9));
  return at;
}

test('a regular file at the limit is read whole; one byte over is refused with its size', async () => {
  const at = await readLeavingNothing(file('at.png', LIMIT));
  assert.equal(at.ok, true);
  if (at.ok) {
    assert.equal(at.bytes.length, LIMIT);
    assert.equal(at.from, join(dir, 'at.png'));
    assert.equal(at.mediaType, undefined);
  }
  const over = await readLeavingNothing(file('over.png', LIMIT + 1));
  refusedWith(over, 'too-large');
  assert.equal(over.size, LIMIT + 1);
  const empty = await readLeavingNothing(file('empty.png', 0));
  assert.equal(empty.ok && empty.bytes.length, 0);
});

test('only a full path: relative paths and what is not a path are refused, as import_app refuses them', async () => {
  for (const path of ['at.png', './at.png', '../at.png', '', 42, null, `${dir}/a\0.png`, `/${'a'.repeat(MAX_IMPORT_PATH)}`, '~at.png', '~user/at.png']) {
    refusedWith(await readLeavingNothing(path), 'bad-path');
  }
});

test('a path that starts with ~/ is under the home folder, as for import_app', async () => {
  const saved = process.env['HOME'];
  process.env['HOME'] = dir;
  try {
    file('home.png', 10);
    const result = await readLeavingNothing('~/home.png');
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.from, join(dir, 'home.png'));
  } finally {
    process.env['HOME'] = saved;
  }
});

test('nothing at the place, or a place this account may not read, is unreadable', async () => {
  refusedWith(await readLeavingNothing(join(dir, 'missing.png')), 'unreadable');
  refusedWith(await readLeavingNothing(join(dir, 'missing', 'deeper.png')), 'unreadable');
  if (process.getuid?.() !== 0) {
    const closed = file('closed.png', 10);
    chmodSync(closed, 0o000);
    refusedWith(await readLeavingNothing(closed), 'unreadable');
    chmodSync(closed, 0o600);
  }
});

test('a folder, a device, a pipe and a socket are not read', async () => {
  const folder = join(dir, 'folder.png');
  mkdirSync(folder);
  refusedWith(await readLeavingNothing(folder), 'not-a-file');
  refusedWith(await readLeavingNothing('/dev/null', LIMIT, DEVICES), 'not-a-file');
  refusedWith(await readLeavingNothing('/dev/zero', LIMIT, DEVICES), 'not-a-file');
  refusedWith(await readLeavingNothing('/dev/random', LIMIT, DEVICES), 'not-a-file');
  const pipe = join(dir, 'pipe.png');
  execFileSync('mkfifo', [pipe]);
  refusedWith(await readLeavingNothing(pipe), 'not-a-file');
  const socketPath = join(dir, 'sock.png');
  const server = createServer();
  // A socket's path has a short limit, so it is bound by its name within the folder.
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    await new Promise<void>((done) => server.listen('sock.png', done));
  } finally {
    process.chdir(cwd);
  }
  try {
    refusedWith(await readLeavingNothing(socketPath), 'not-a-file');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('a link is followed once: to a file it is read, and what it points to is judged the same way', async () => {
  const target = file('target.png', 20);
  const absolute = join(dir, 'abs-link.png');
  symlinkSync(target, absolute);
  const byAbsolute = await readLeavingNothing(absolute);
  assert.equal(byAbsolute.ok, true);
  if (byAbsolute.ok) {
    assert.equal(byAbsolute.bytes.length, 20);
    assert.equal(byAbsolute.from, target);
  }
  mkdirSync(join(dir, 'sub'));
  const relative = join(dir, 'sub', 'rel-link.png');
  symlinkSync('../target.png', relative);
  const byRelative = await readLeavingNothing(relative);
  assert.equal(byRelative.ok && byRelative.from, target);
  // What a link points to is held to the same rules.
  const toLarge = join(dir, 'to-large.png');
  symlinkSync(file('large.png', LIMIT + 5), toLarge);
  const large = await readLeavingNothing(toLarge);
  refusedWith(large, 'too-large');
  assert.equal(large.size, LIMIT + 5);
  const toDevice = join(dir, 'to-device.png');
  symlinkSync('/dev/zero', toDevice);
  refusedWith(await readLeavingNothing(toDevice, LIMIT, ['.png', 'zero']), 'not-a-file');
  const toFolder = join(dir, 'to-folder.png');
  mkdirSync(join(dir, 'linked-folder.png'));
  symlinkSync(join(dir, 'linked-folder.png'), toFolder);
  refusedWith(await readLeavingNothing(toFolder), 'not-a-file');
  const dangling = join(dir, 'dangling.png');
  symlinkSync(join(dir, 'nowhere.png'), dangling);
  refusedWith(await readLeavingNothing(dangling), 'unreadable');
});

test('a link to a link is not followed', async () => {
  const target = file('end.png', 20);
  const first = join(dir, 'first.png');
  const second = join(dir, 'second.png');
  symlinkSync(target, first);
  symlinkSync(first, second);
  const result = await readLeavingNothing(second);
  refusedWith(result, 'link');
  const loop = join(dir, 'loop.png');
  symlinkSync(loop, loop);
  refusedWith(await readLeavingNothing(loop), 'link');
});

test('a limit that is not a whole number of bytes reads nothing but an empty file', async () => {
  const at = file('small.png', 3);
  for (const max of [Number.NaN, -1, 1.5, '10' as unknown as number]) refusedWith(await readLeavingNothing(at, max), 'too-large');
});

test('only names with the endings given: compared without regard to case, before anything on disk is looked at', async () => {
  const upper = file('UPPER.PNG', 10);
  assert.equal((await readLeavingNothing(upper)).ok, true);
  const mixed = file('mixed.JpEg', 10);
  assert.equal((await readLeavingNothing(mixed)).ok, true);
  const said = 'Only a file whose name ends in .png, .jpg, .jpeg, .gif, .webp is read, so nothing was read.';
  // A large file, a missing one, a folder and a device of another name all give the same refusal: nothing tells them apart.
  const secret = file('secret.txt', LIMIT * 5);
  mkdirSync(join(dir, 'a-folder'));
  const outcomes = [];
  for (const path of [secret, join(dir, 'missing.txt'), join(dir, 'missing-folder', 'deeper.txt'), join(dir, 'a-folder'), '/dev/zero', join(dir, 'x.png.txt'), join(dir, 'png')]) {
    const result = await readLeavingNothing(path);
    refusedWith(result, 'wrong-ending');
    outcomes.push(result);
  }
  for (const r of outcomes) assert.deepEqual(r, { ok: false, code: 'wrong-ending', message: said });
});

test('only names with the endings given: a link is judged by the name it points to', async () => {
  const secret = file('notes.txt', 10);
  const disguised = join(dir, 'disguised.png');
  symlinkSync(secret, disguised);
  refusedWith(await readLeavingNothing(disguised), 'wrong-ending');
  const missing = join(dir, 'to-missing-text.png');
  symlinkSync(join(dir, 'missing.txt'), missing);
  const a = await readLeavingNothing(missing);
  const b = await readLeavingNothing(disguised);
  assert.deepEqual(a, b, 'a link to a missing file and to an existing one of another name give the same refusal');
});

test('only names with the endings given: no list, or an empty one, reads nothing', async () => {
  const at = file('listed.png', 10);
  for (const endings of [[], [''], undefined, '.png']) {
    const result = await readFileBytes(at, LIMIT, endings as unknown as string[]);
    refusedWith(result, 'wrong-ending');
  }
  const none = await readFileBytes(at, LIMIT, []);
  assert.equal(none.ok === false && none.message, 'No file-name endings are taken, so nothing was read.');
});
