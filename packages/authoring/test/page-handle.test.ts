/**
 * The handle that names a draft for the tools of the app's page: made only
 * with the key of the drafts folder, checked by any process on that folder,
 * its sequence rising across processes, and refused, reading nothing of the
 * draft, when it is malformed, forged, too long, of another key or of a
 * draft that is gone. A key file of another shape is never replaced. The
 * page key: one for the folder, no handle, and checked against nothing else.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { lstatSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDrafts } from '../src/drafts.ts';
import { HANDLE_KEY_BYTES, HANDLE_KEY_FILE, HANDLE_RECORD_FILE, MAX_HANDLE_CHARS, PAGE_KEY_CHARS, PAGE_KEY_PATTERN, PageHandles } from '../src/page-handle.ts';
import { AGENT, counter, here, tempRoot } from './drafts-fixtures.ts';
import { spyOnFiles } from './server-helpers.ts';

async function store(t: { after(fn: () => void): void }) {
  const { root, drafts: folder } = tempRoot(t);
  const drafts = await openDrafts({ folder });
  const made = await drafts.createDraft({ name: 'todo', definition: counter(), intent: 'Make it', by: AGENT });
  assert.ok(made.ok);
  return { root, folder: drafts.folder, drafts };
}

/** A handle with one character of its MAC changed. */
function forged(handle: string): string {
  const last = handle.at(-1)!;
  return `${handle.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;
}

test('a handle names one draft, another store on the same folder checks it, and its sequence rises with every handle made in either', async (t) => {
  const { folder, drafts } = await store(t);
  const one = new PageHandles(drafts);
  const other = new PageHandles(await openDrafts({ folder }));
  const first = await one.mint('todo');
  assert.ok(first !== undefined && first.length <= MAX_HANDLE_CHARS);
  assert.deepEqual(await other.check(first), { ok: true, name: 'todo', seq: 1, newest: true });
  const second = await other.mint('todo');
  assert.ok(second !== undefined && second !== first);
  assert.deepEqual(await one.check(second), { ok: true, name: 'todo', seq: 2, newest: true });
  // The first handle still names the draft, and is no longer the newest.
  assert.deepEqual(await one.check(first), { ok: true, name: 'todo', seq: 1, newest: false });
  // The key is one file of 32 bytes, readable by its owner only, and the sequence is kept in the draft's data folder.
  const key = join(folder, HANDLE_KEY_FILE);
  assert.equal(statSync(key).size, HANDLE_KEY_BYTES);
  assert.equal(statSync(key).mode & 0o777, 0o600);
  const record = JSON.parse(readFileSync(join(folder, 'todo', '.oad', HANDLE_RECORD_FILE), 'utf8')) as { draft: string; seq: number };
  assert.equal(record.seq, 2);
  assert.match(record.draft, /^[0-9a-f]{32}$/);
  // A draft that does not exist gets no handle.
  assert.equal(await one.mint('missing'), undefined);
  assert.equal(await one.mint('../todo'), undefined);
});

test('two processes that make the key, the page key and handles at the same moment end with one key, one page key, and every handle has a sequence of its own', async (t) => {
  const { root, folder } = await store(t);
  const go = join(root, 'go');
  const run = (): { ready: Promise<void>; done: Promise<{ made: string[]; key: string }> } => {
    let ready!: () => void;
    const isReady = new Promise<void>((r) => (ready = r));
    const done = new Promise<{ made: string[]; key: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [join(here, 'page-handle-child.ts'), folder, '10', go], { stdio: ['ignore', 'pipe', 'pipe'] });
      const killer = setTimeout(() => child.kill('SIGKILL'), 90_000);
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8').on('data', (d: string) => {
        out += d;
        if (out.startsWith('ready\n')) ready();
      });
      child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
      child.on('exit', (code) => {
        clearTimeout(killer);
        ready();
        if (code === 0) resolve(JSON.parse(out.slice('ready\n'.length)) as { made: string[]; key: string });
        else reject(new Error(`the child ended with ${code}: ${err}`));
      });
    });
    return { ready: isReady, done };
  };
  const one = run();
  const two = run();
  // Both wait for this file once they are ready, so that each makes its key at the same moment.
  await Promise.all([one.ready, two.ready]);
  writeFileSync(go, '');
  const [a, b] = await Promise.all([one.done, two.done]);
  const all = [...a.made, ...b.made];
  assert.equal(all.length, 20);
  const handles = new PageHandles(await openDrafts({ folder }));
  // Both processes got the one page key, and a third process on the folder has it too.
  assert.match(a.key, PAGE_KEY_PATTERN);
  assert.equal(a.key, b.key);
  assert.equal(await handles.pageKey(), a.key);
  assert.equal(await handles.checkKey(a.key), true);
  const seqs: number[] = [];
  const newest: number[] = [];
  for (const h of all) {
    const checked = await handles.check(h);
    assert.ok(checked.ok, 'a handle of one of the two processes was refused: the two made different keys');
    seqs.push(checked.seq);
    if (checked.newest) newest.push(checked.seq);
  }
  assert.deepEqual(seqs.sort((x, y) => x - y), Array.from({ length: 20 }, (_, i) => i + 1));
  // The newest is the one with the highest sequence, whichever process made it.
  assert.deepEqual(newest, [20]);
});

test('a malformed, forged or too long handle, or one of another key, is refused, and nothing of the draft is read for it', async (t) => {
  const { folder, drafts } = await store(t);
  const handles = new PageHandles(drafts);
  const good = (await handles.mint('todo'))!;
  const [name, draft, seq, mac] = good.split('.') as [string, string, string, string];
  const otherKey = await (async () => {
    const { drafts: elsewhere } = await store(t);
    return (await new PageHandles(elsewhere).mint('todo'))!;
  })();
  const bad: unknown[] = [
    '',
    'todo',
    forged(good),
    `${name}.${draft}.${Number(seq) + 1}.${mac}`,
    `${name}.${'0'.repeat(32)}.${seq}.${mac}`,
    `other.${draft}.${seq}.${mac}`,
    `${good}x`,
    `${good}.`,
    good.toUpperCase(),
    `${name}.${draft}.0${seq}.${mac}`,
    `${name}.${draft}.${seq}.${mac}=`,
    otherKey,
    'x'.repeat(MAX_HANDLE_CHARS + 1),
    `${good}${' '.repeat(MAX_HANDLE_CHARS)}`,
    42,
    null,
    { handle: good },
  ];
  const key = join(folder, HANDLE_KEY_FILE);
  for (const handle of bad) {
    const spy = spyOnFiles();
    let checked;
    try {
      checked = await handles.check(handle);
    } finally {
      spy.restore();
    }
    assert.deepEqual(checked, { ok: false }, String(handle).slice(0, 80));
    // At most the key is looked at; nothing of any draft is read, and nothing is written.
    assert.ok(spy.paths.every((p) => p === key), `${String(handle).slice(0, 80)}: ${spy.paths.join(', ')}`);
  }
  assert.equal((await handles.check(good)).ok, true);
});

test('a handle of a draft that was removed does nothing to a later draft of the same name', async (t) => {
  const { folder, drafts } = await store(t);
  const handles = new PageHandles(drafts);
  const old = (await handles.mint('todo'))!;
  assert.equal((await handles.check(old)).ok, true);
  rmSync(join(folder, 'todo'), { recursive: true, force: true });
  assert.deepEqual(await handles.check(old), { ok: false });
  assert.ok((await drafts.createDraft({ name: 'todo', definition: counter(), intent: 'Again', by: AGENT })).ok);
  // Before and after the new draft's first handle, the old one names nothing.
  assert.deepEqual(await handles.check(old), { ok: false });
  const fresh = (await handles.mint('todo'))!;
  assert.deepEqual(await handles.check(fresh), { ok: true, name: 'todo', seq: 1, newest: true });
  assert.deepEqual(await handles.check(old), { ok: false });
});

test('a key file of another size or shape is refused and never replaced, one line says so, and a key made again in place of a removed one is taken up', async (t) => {
  const { folder, drafts } = await store(t);
  const key = join(folder, HANDLE_KEY_FILE);
  const lines: string[] = [];
  const handles = new PageHandles(drafts, { log: (l) => lines.push(l) });
  const good = (await handles.mint('todo'))!;
  for (const shape of ['short', 'long', 'link']) {
    unlinkSync(key);
    if (shape === 'short') writeFileSync(key, Buffer.alloc(HANDLE_KEY_BYTES - 1, 1), { mode: 0o600 });
    if (shape === 'long') writeFileSync(key, Buffer.alloc(HANDLE_KEY_BYTES + 1, 1), { mode: 0o600 });
    if (shape === 'link') {
      writeFileSync(join(folder, 'elsewhere'), Buffer.alloc(HANDLE_KEY_BYTES, 1));
      symlinkSync(join(folder, 'elsewhere'), key);
    }
    const before = lstatSync(key);
    assert.equal(await handles.mint('todo'), undefined, shape);
    assert.deepEqual(await handles.check(good), { ok: false }, shape);
    const after = lstatSync(key);
    assert.equal(after.ino, before.ino, `${shape}: the key file was replaced`);
    assert.equal(after.size, before.size, shape);
    // Another store on the folder does the same.
    assert.equal(await new PageHandles(await openDrafts({ folder })).mint('todo'), undefined, shape);
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /is not a file of 32 bytes as these tools make it, so it was left as it is/);
  assert.equal(lines[0]!.includes(good), false);
  // Once it is removed, a key is made again, and the handles of the old key name nothing.
  unlinkSync(key);
  const again = (await handles.mint('todo'))!;
  assert.equal((await handles.check(again)).ok, true);
  assert.deepEqual(await handles.check(good), { ok: false });
  // Checking never makes a key.
  unlinkSync(key);
  assert.deepEqual(await new PageHandles(await openDrafts({ folder })).check(again), { ok: false });
  assert.throws(() => lstatSync(key));
});

test('the page key is made with the key file when there is none, is the same in every store on the folder and is no handle; one of another folder, shape or length, or a handle, is refused, with nothing but the key file looked at', async (t) => {
  const { folder, drafts } = await store(t);
  const handles = new PageHandles(drafts);
  const keyFile = join(folder, HANDLE_KEY_FILE);
  // Checking makes no key; getting the page key does.
  assert.equal(await handles.checkKey('A'.repeat(PAGE_KEY_CHARS)), false);
  assert.throws(() => lstatSync(keyFile));
  const key = (await handles.pageKey())!;
  assert.match(key, PAGE_KEY_PATTERN);
  assert.equal(statSync(keyFile).size, HANDLE_KEY_BYTES);
  assert.equal(await new PageHandles(await openDrafts({ folder })).pageKey(), key);
  const handle = (await handles.mint('todo'))!;
  // The key is no handle, and no handle is the key.
  assert.deepEqual(await handles.check(key), { ok: false });
  assert.equal(await handles.checkKey(handle), false);
  assert.equal(handle.split('.').at(-1) === key, false);
  const otherFolder = (await new PageHandles((await store(t)).drafts).pageKey())!;
  assert.notEqual(otherFolder, key);
  const changed = `${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`;
  for (const given of [otherFolder, changed, key.slice(0, -1), `${key}A`, `${key.slice(0, -1)}=`, `${key.slice(0, -1)}.`, '', handle, 42, null, { key }, [key]] as unknown[]) {
    const spy = spyOnFiles();
    let ok;
    try {
      ok = await handles.checkKey(given);
    } finally {
      spy.restore();
    }
    assert.equal(ok, false, String(given).slice(0, 80));
    // A key of the right shape costs a look at the key file and nothing more; one of another shape, not even that.
    const shaped = typeof given === 'string' && PAGE_KEY_PATTERN.test(given);
    assert.ok(shaped ? spy.paths.every((p) => p === keyFile) : spy.paths.length === 0, `${String(given).slice(0, 80)}: ${spy.paths.join(', ')}`);
  }
  assert.equal(await handles.checkKey(key), true);
  // A key file of another shape gives no page key and accepts none; a key made again gives another.
  unlinkSync(keyFile);
  writeFileSync(keyFile, Buffer.alloc(HANDLE_KEY_BYTES - 1, 1), { mode: 0o600 });
  assert.equal(await handles.pageKey(), undefined);
  assert.equal(await handles.checkKey(key), false);
  unlinkSync(keyFile);
  const again = (await handles.pageKey())!;
  assert.match(again, PAGE_KEY_PATTERN);
  assert.notEqual(again, key);
  assert.equal(await handles.checkKey(key), false);
  assert.equal(await handles.checkKey(again), true);
});
