/**
 * The follower of a draft that runs: a change of the draft's files on disk
 * is started in place by the process that runs the app, and never beside an
 * operation that holds the draft.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLLOW_MS } from '../src/server-runs.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { createDraft, eventually, inThisProcess } from './server-owner-helpers.ts';

test("a change written to a running draft's files while the draft is held is started only once the draft is released", async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  // Started as the tools start it: inside the draft's own turn, which is where the follower's timer is made.
  const opened = await h.drafts.exclusive('counter', () => h.runs.open('counter'));
  assert.ok(opened.ok && opened.started);
  assert.equal(h.runs.startedWith('counter')?.version, '1.0.0');
  const file = join(drafts, 'counter', 'app.oad.json');
  await h.drafts.exclusive('counter', async () => {
    const definition = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...definition, version: '1.0.1' }));
    // Well beyond the follower's pace: while the draft is held, nothing is started in its place.
    await new Promise((r) => setTimeout(r, 3 * FOLLOW_MS));
    assert.equal(h.runs.startedWith('counter')?.version, '1.0.0');
  });
  await eventually(() => h.runs.startedWith('counter')?.version === '1.0.1', 'the follower to start the version on disk');
  assert.equal(await h.runs.where('counter'), 'here');
});
