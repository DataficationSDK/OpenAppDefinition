/**
 * The page's key through two real processes of the tools on one drafts
 * folder: it is in the page the page's process (U) serves and nowhere else.
 * No result of the model's process (M) holds it, the frame sends it only as
 * the key of its calls and keeps it in no element, and neither the record of
 * calls nor standard error holds it. A caller that has a handle and no key,
 * or a wrong key, is refused as a wrong handle is, and nothing is started
 * for it. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_FOLDER } from '../src/drafts.ts';
import { RECORD_FILE } from '../src/server-owner.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { keyIn, stateOnDisk, todo } from './server-page-fixtures.ts';
import { CHROME, SKIP, checkSent, handleOf, load, occurrences, record, servedKey } from './real-chat-checks.ts';
import { readPage, until, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Answer, Served, ToolResult } from './real-chat-server.ts';

/** Every file under a folder, with its text. */
function filesUnder(dir: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...filesUnder(p));
    else if (st.size < 4 * 1024 * 1024) out.push({ path: p, text: readFileSync(p, 'latin1') });
  }
  return out;
}

/** What U answered to a call of a page's tool that a caller made directly, not the page. */
function refusal(a: Answer): unknown {
  return (a.result as ToolResult | undefined)?.structuredContent ?? a.error;
}

test('the page key through two real processes: in the page U serves and nowhere else, and a handle without it starts nothing', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m: Served = await startServer('M', drafts);
  const u: Served = await startServer('U', drafts);
  // Every result of a model's tool, and every answer to a listing, that M or U gave in this test.
  const results: { what: string; text: string }[] = [];
  const keep = (what: string, value: unknown): void => {
    results.push({ what, text: JSON.stringify(value) });
  };
  const call = async (tool: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
    const r = await m.call(tool, args);
    keep(`M ${tool}`, r);
    return r;
  };

  const created = await call('create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' });
  assert.equal(created.isError, undefined, textOf(created));
  const handle = handleOf(created);
  for (const tool of ['guide', 'list_apps']) await call(tool);
  await call('read_app', { name: 'todo' });
  await call('look_at_app', { name: 'todo' });
  keep('M tools/list', await m.list());
  keep('M resources/list', await m.request('resources/list', {}));
  keep('U resources/list', await u.request('resources/list', {}));
  const uTools = await u.list();
  keep('U tools/list', uTools);

  // The page as each process serves it: one key, the same in both, at one address.
  const fromU = await readPage(u, uTools);
  const mTools = await m.list();
  const fromM = await readPage(m, mTools);
  const key = servedKey(fromU);
  assert.equal(keyIn(fromM), key, 'both processes serve the page with one key');
  assert.equal(occurrences(fromU, key), 1, 'the key is in the page once');
  assert.equal(mTools.find((x) => x.name === 'create_app')?._meta?.ui?.resourceUri, uTools.find((x) => x.name === 'create_app')?._meta?.ui?.resourceUri, 'one address in both');
  t.diagnostic(`the page's address: ${uTools.find((x) => x.name === 'create_app')?._meta?.ui?.resourceUri}; the key is ${key.length} characters`);

  // A caller with the handle of a result and no key, then with a wrong key of the right shape: refused as a wrong handle, and nothing started.
  const runFile = join(drafts, 'todo', DATA_FOLDER, RECORD_FILE);
  const linesBefore = record(drafts).length;
  const noKey = await u.request('tools/call', { name: 'app_view', arguments: { handle, since: -1, start: true, from: 'meta' } });
  t.diagnostic(`U's app_view with a handle and no key: ${JSON.stringify(refusal(noKey))}`);
  const wrong = key.startsWith('A') ? `B${key.slice(1)}` : `A${key.slice(1)}`;
  const wrongKey = await u.request('tools/call', { name: 'app_view', arguments: { key: wrong, handle, since: -1, start: true, from: 'meta' } });
  t.diagnostic(`U's app_view with a handle and a wrong key: ${JSON.stringify(refusal(wrongKey))}`);
  const answerNoKey = await u.request('tools/call', { name: 'app_answer', arguments: { handle, id: 'x', answer: {} } });
  const openNoKey = await u.request('tools/call', { name: 'app_open_in_browser', arguments: { key: wrong, handle } });
  for (const [what, a] of [['no key', noKey], ['a wrong key', wrongKey], ['app_answer with no key', answerNoKey], ['app_open_in_browser with a wrong key', openNoKey]] as const) {
    const r = a.result as ToolResult;
    assert.equal(r.isError, true, what);
    assert.equal(r.structuredContent?.['refused'], 'bad-handle', what);
    assert.equal(r.structuredContent?.['app'], undefined, `${what}: the refusal names no app`);
  }
  assert.equal(existsSync(runFile), false, 'no record of a running app');
  assert.equal(stateOnDisk(drafts, 'todo'), '', 'no data of a running app');
  // The record is written after each answer is on its way: its four lines are waited for.
  const refusedLines = await until('the four refusals in the record', () => (record(drafts).length >= linesBefore + 4 ? record(drafts).slice(linesBefore) : null), 10_000);
  assert.equal(refusedLines.length, 4);
  t.diagnostic(`the record of those calls:\n${refusedLines.join('\n')}`);
  assert.ok(refusedLines.every((l) => /"ok":false/.test(l) && !/"app":/.test(l)), 'each is recorded as refused, with no app');
  const listed = textOf(await call('list_apps'));
  t.diagnostic(`list_apps after the refusals: ${listed}`);
  assert.doesNotMatch(listed, /runs at|running/, 'M knows of no running app');

  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    assert.equal(servedKey(page.served), key);
    const frame = await page.draw({ tool: 'create_app', args: {}, result: created });
    await frame.waitText('Tasks: 0', 40_000);
    t.diagnostic(`the frame shows the app (load ${load()}); the record of a running app is there: ${existsSync(runFile)}`);
    for (let i = 1; i <= 3; i++) {
      await frame.press('Add a task');
      await frame.waitText(`Tasks: ${i}`, 10_000);
    }
    // More of the model's tools, while the app runs.
    const changed = await call('change_app', { name: 'todo', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/1/props/label', value: 'New task' }], intent: 'Say new task' });
    assert.equal(changed.isError, undefined, textOf(changed));
    const newer = await page.draw({ tool: 'change_app', args: {}, result: changed });
    await newer.waitText('Tasks: 3', 30_000);
    await call('look_at_app', { name: 'todo' });
    await call('open_app', { name: 'todo' });
    await call('undo_change', { name: 'todo' });
    await call('list_apps');
    await checkSent(frame, handle, key, 'the first frame');
    await checkSent(newer, handleOf(changed), key, 'the newer frame');
    const calls = page.relayed.filter((r) => !r.refusedByChat);
    t.diagnostic(`calls the frames made: ${calls.length}, every one with the key: ${calls.every((c) => c.args['key'] === key)}`);
    assert.ok(calls.length > 0 && calls.every((c) => c.args['key'] === key));
    // What U answered the frames holds no key either.
    for (const r of page.relayed) keep(`U ${r.name} for frame ${r.frame}`, r.result ?? r.error);
  });

  // Nowhere else: no result, no line of the record, nothing either process wrote to standard error, no file of the drafts folder.
  for (const r of results) assert.equal(r.text.includes(key), false, `${r.what} holds the key`);
  t.diagnostic(`${results.length} results and listings searched`);
  const lines = record(drafts);
  assert.ok(lines.length > 0);
  assert.equal(lines.some((l) => l.includes(key)), false, 'a line of the record holds the key');
  assert.equal(m.stderr().includes(key), false, 'M wrote the key to standard error');
  assert.equal(u.stderr().includes(key), false, 'U wrote the key to standard error');
  const files = filesUnder(drafts);
  assert.deepEqual(files.filter((f) => f.text.includes(key)).map((f) => f.path), [], 'a file of the drafts folder holds the key');
  t.diagnostic(`${lines.length} lines of the record and ${files.length} files of the drafts folder searched; standard error of M ${m.stderr().length} and of U ${u.stderr().length} characters`);
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
