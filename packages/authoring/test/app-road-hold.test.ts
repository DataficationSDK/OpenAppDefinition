/**
 * A page's question that may wait, through the real road to an app that
 * runs in this process: it is answered when a press of the same page
 * changes the app (as soon as the app's new tree reaches the road, which
 * may be before the press's own answer, and no sooner than
 * `HELD_ANSWER_GAP_MS` after the page was last given a tree), when the app is replaced by a new
 * version, when the app is closed, and when the road or the page's tools
 * close; each long before its wait is over, and nothing is left waiting.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PageHandles } from '../src/page-handle.ts';
import { HELD_ANSWER_GAP_MS, MAX_HOLD_MS, createPageTools } from '../src/server-page-tools.ts';
import type { PageCall } from '../src/server-page-tools.ts';
import { AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { HELLO, createDraft, inThisProcess, press } from './server-owner-helpers.ts';
import type { Here } from './server-owner-helpers.ts';

const data = (c: PageCall): Record<string, unknown> => (c.result.structuredContent ?? {}) as Record<string, unknown>;
const revisionOf = (c: PageCall): number | undefined => (data(c)['tree'] as { revision?: number } | undefined)?.revision;

async function opened(t: Parameters<typeof tempRoot>[0]) {
  const { drafts: folder } = tempRoot(t);
  const u = await inThisProcess(t, folder);
  await createDraft(u.drafts, 'counter', counter());
  const handles = new PageHandles(u.drafts);
  const handle = (await handles.mint('counter'))!;
  const key = (await handles.pageKey())!;
  const tools = createPageTools({ road: u.road, handles });
  t.after(() => tools.close());
  const hello = await tools.call('app_view', { key, handle, since: -1, message: HELLO, start: true });
  assert.equal(data(hello)['state'], 'running', JSON.stringify(data(hello)).slice(0, 300));
  return { u, tools, handle, key, tree: data(hello)['tree'], revision: revisionOf(hello)! };
}

/** Asks a question that may wait the longest the tools allow, and gives its answer and when it came. */
async function question(o: Awaited<ReturnType<typeof opened>>, since: number): Promise<{ call: PageCall; ms: number; at: number }> {
  const start = Date.now();
  const call = await o.tools.call('app_view', { key: o.key, handle: o.handle, since, wait: MAX_HOLD_MS });
  return { call, ms: Date.now() - start, at: Date.now() };
}

/** Changes the counter's first line and starts the new version in place, as a model's change does. */
async function replaceVersion(u: Here): Promise<void> {
  await u.drafts.exclusive('counter', async () => {
    const changed = await u.drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/0/props/value', value: '=`Total ${state.count}`' }], intent: 'Say it another way', by: AGENT });
    assert.ok(changed.ok, changed.ok ? '' : changed.message);
    await u.runs.replace('counter');
  });
}

test('a held question is answered with the tree a press of the same page made, no sooner than the gap after the page was last given a tree', async (t) => {
  const o = await opened(t);
  const helloAt = Date.now();
  const asked = question(o, o.revision);
  await new Promise((r) => setTimeout(r, 300));
  const pressed = await o.tools.call('app_view', { key: o.key, handle: o.handle, since: o.revision, message: press(o.tree, 'Add one', 1) });
  const pressedAt = Date.now();
  const after = revisionOf(pressed);
  assert.ok(after !== undefined && after > o.revision, 'the press was answered with the new tree');
  const got = await asked;
  t.diagnostic(`the held question was answered ${got.at - pressedAt} ms after the press's answer, ${got.ms} ms after it was asked`);
  assert.equal(revisionOf(got.call), after, 'the held question gives the same tree, which the page then drops as not newer');
  // Whichever of the two answers gave the page the tree first, the held one came no sooner than the gap after the hello's.
  assert.ok(got.at - helloAt >= HELD_ANSWER_GAP_MS, `answered ${got.at - helloAt} ms after the hello's tree`);
  assert.ok(got.ms < MAX_HOLD_MS, 'long before its wait was over');
  // Asked again holding the newest: held to the end of its wait, then answered with nothing new.
  const idle = await question(o, after!);
  assert.equal(revisionOf(idle.call), undefined);
  assert.ok(idle.ms >= MAX_HOLD_MS - 50, `answered after ${idle.ms} ms`);
  assert.equal(idle.call.idle, true);
});

test('a held question is answered when the app is replaced by a new version, with the new run', async (t) => {
  const o = await opened(t);
  const before = data(await o.tools.call('app_view', { key: o.key, handle: o.handle, since: o.revision }))['epoch'];
  const asked = question(o, o.revision);
  await new Promise((r) => setTimeout(r, 200));
  const replacing = replaceVersion(o.u);
  const got = await asked;
  await replacing;
  t.diagnostic(`answered after ${got.ms} ms: ${JSON.stringify({ state: data(got.call)['state'], refused: data(got.call)['refused'], epochChanged: data(got.call)['epoch'] !== before })}`);
  assert.ok(got.ms < MAX_HOLD_MS, `answered after ${got.ms} ms`);
  assert.notEqual(data(got.call)['epoch'], before, 'the answer is of the new run (or says the app is being started again)');
});

test('a held question is answered when the app is closed, and when the road closes', async (t) => {
  const o = await opened(t);
  const asked = question(o, o.revision);
  await new Promise((r) => setTimeout(r, 200));
  await o.u.runs.closeAll();
  const got = await asked;
  t.diagnostic(`answered after ${got.ms} ms: ${JSON.stringify(data(got.call)).slice(0, 200)}`);
  assert.ok(got.ms < MAX_HOLD_MS, `answered after ${got.ms} ms`);
  assert.notEqual(data(got.call)['state'], 'running', 'the answer says the app is not running');
  assert.equal(o.u.road.states(), 0, 'nothing is kept for the app');

  const p = await opened(t);
  const held = question(p, p.revision);
  await new Promise((r) => setTimeout(r, 200));
  await p.u.road.close();
  const ended = await held;
  assert.ok(ended.ms < 1000, `answered ${ended.ms} ms after it was asked`);
});

test('a held question is answered with nothing new when the page\'s tools close', async (t) => {
  const o = await opened(t);
  const asked = question(o, o.revision);
  await new Promise((r) => setTimeout(r, 200));
  o.tools.close();
  const got = await asked;
  assert.ok(got.ms < 1000, `answered ${got.ms} ms after it was asked`);
  assert.equal(data(got.call)['state'], 'running');
  assert.equal(revisionOf(got.call), undefined);
});
