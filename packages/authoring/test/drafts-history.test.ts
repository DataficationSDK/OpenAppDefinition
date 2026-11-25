/**
 * The bounds of a draft's history: at most 200 entries and 8 MiB, past
 * which a change first rolls it over; a history larger than the bound is
 * treated as one that cannot be read.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '@openappdefinition/core';
import type { History, HistoryEntry } from '@openappdefinition/core';
import { MAX_HISTORY_BYTES, MAX_HISTORY_ENTRIES, MAX_ROLLED_OVER } from '../src/drafts.ts';
import type { Drafts } from '../src/drafts.ts';
import { AGENT, counter, listing, readDefinition, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';

/** Writes a history of `count` entries that ends at the draft's file, each with an intent of `pad` characters. */
async function fullHistory(folder: string, name: string, count: number, pad = 10): Promise<void> {
  const current = readDefinition(folder, name);
  const head = await digest(current);
  const entries: HistoryEntry[] = Array.from({ length: count }, (_, i) => ({
    version: '1.0.0',
    at: '2026-11-01T00:00:00Z',
    by: { kind: 'agent', id: 'earlier' },
    intent: `${i} ${'p'.repeat(pad)}`,
    patch: [],
    digest: i === count - 1 ? head : `earlier-${i}`,
  }));
  const history: History = { oadHistory: '0.2', id: String(current['id']), entries };
  writeFileSync(join(folder, name, 'app.oad.history.json'), JSON.stringify(history));
}

async function created(drafts: Drafts): Promise<void> {
  const r = await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT });
  assert.ok(r.ok, JSON.stringify(r));
}

test('histories set aside are pruned in the order they were set aside, also after the clock was set back', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  await fullHistory(folder, 'counter', MAX_HISTORY_ENTRIES);
  // Set aside while the clock read a time far ahead of the one it reads now.
  for (let i = 0; i < MAX_ROLLED_OVER; i++) writeFileSync(join(folder, 'counter', `app.oad.history.rolled-over-2999-01-0${i + 1}T00-00-00-000Z.json`), '{}');
  const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 7 }], intent: 'Start at seven', by: AGENT });
  assert.ok(changed.ok, JSON.stringify(changed));
  const aside = changed.historyStarted?.aside ?? '';
  assert.equal(aside, 'app.oad.history.rolled-over-2999-01-05T00-00-00-001Z.json', 'named after the latest, though the clock reads an earlier time');
  const rolled = listing(join(folder, 'counter')).filter((f) => f.startsWith('app.oad.history.rolled-over-'));
  assert.ok(rolled.includes(aside), 'the history set aside last is kept');
  assert.ok(!rolled.includes('app.oad.history.rolled-over-2999-01-01T00-00-00-000Z.json'), 'the one set aside first was dropped');
  assert.equal(rolled.length, MAX_ROLLED_OVER);
});

test('a change that would take the history past 200 entries rolls it over first, and keeps at most 5 rolled over', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  await fullHistory(folder, 'counter', MAX_HISTORY_ENTRIES);
  for (let i = 0; i < MAX_ROLLED_OVER; i++) writeFileSync(join(folder, 'counter', `app.oad.history.rolled-over-2020-01-0${i + 1}T00-00-00-000Z.json`), '{}');
  const before = readDefinition(folder, 'counter');
  const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 7 }], intent: 'Start at seven', by: AGENT });
  assert.ok(changed.ok, JSON.stringify(changed));
  assert.equal(changed.historyStarted?.why, 'rolled-over');
  const files = listing(join(folder, 'counter'));
  const rolled = files.filter((f) => f.startsWith('app.oad.history.rolled-over-'));
  assert.equal(rolled.length, MAX_ROLLED_OVER, files.join(', '));
  assert.ok(!rolled.includes('app.oad.history.rolled-over-2020-01-01T00-00-00-000Z.json'), 'the oldest was dropped');
  assert.ok(rolled.includes(changed.historyStarted?.aside ?? ''), 'the full history is kept under the name the result gives');
  assert.equal((JSON.parse(readFileSync(join(folder, 'counter', changed.historyStarted!.aside!), 'utf8')) as History).entries.length, MAX_HISTORY_ENTRIES);
  // The base is the definition as it stood, and the new history starts from it with this change.
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'counter', 'app.oad.base.json'), 'utf8')), before);
  const history = readHistoryFile(folder, 'counter');
  assert.deepEqual(history.base, { version: '1.0.0', digest: await digest(before) });
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0]!.intent, 'Start at seven');
  // Right after a roll-over there is nothing to take back.
  const undo = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.equal(undo.ok, false);
  assert.match((undo as { message: string }).message, /nothing to take back: the history of "counter" was started again from a saved copy/);
  // The next change extends the new history, and can be taken back by replaying it from its base.
  assert.ok((await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally', by: AGENT })).ok);
  const back = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.ok(back.ok, JSON.stringify(back));
  assert.equal(back.version, '1.0.1');
});

test('a change that would take the history past 8 MiB rolls it over first', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  // 20 entries of about 418000 characters each: just under the bound, which the next entry passes.
  await fullHistory(folder, 'counter', 20, Math.floor((MAX_HISTORY_BYTES - 2000) / 20) - 200);
  const size = statSync(join(folder, 'counter', 'app.oad.history.json')).size;
  assert.ok(size < MAX_HISTORY_BYTES && size > MAX_HISTORY_BYTES - 6000, String(size));
  const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: 'q'.repeat(8000) }], intent: 'A longer description', by: AGENT });
  assert.ok(changed.ok, JSON.stringify(changed));
  assert.equal(changed.historyStarted?.why, 'rolled-over');
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
});

test('a history file larger than 8 MiB is kept aside as one that cannot be read', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  writeFileSync(join(folder, 'counter', 'app.oad.history.json'), `{"pad": "${'x'.repeat(MAX_HISTORY_BYTES)}"}`);
  const undo = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.match((undo as { message: string }).message, /could not be read \(it is larger than 8388608 bytes\)/);
  const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 1 }], intent: 'Start at one', by: AGENT });
  assert.ok(changed.ok, JSON.stringify(changed));
  assert.equal(changed.historyStarted?.why, 'unreadable');
  assert.equal(listing(join(folder, 'counter')).filter((f) => f.startsWith('app.oad.history.unreadable-')).length, 1);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 2);
});

/** The store's steps that write a history, reached for the cases no change can make by itself now. */
type Steps = { ok: true; steps: { write: () => Promise<void> }[]; asideName?: string } | { ok: false; message: string };
function historySteps(drafts: Drafts, name: string, history: History, before: Record<string, unknown>, rolled: boolean, aside: 'unreadable' | undefined): Promise<Steps> {
  const store = drafts as unknown as { historySteps(files: unknown, h: History, b: unknown, r: boolean, a: 'unreadable' | undefined): Promise<Steps> };
  return store.historySteps(drafts.files(name), history, { value: before, digest: '', version: String(before['version']) }, rolled, aside);
}

test('a history set aside as unreadable is not moved again when the new one is also rolled over', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  writeFileSync(join(folder, 'counter', 'app.oad.history.json'), 'not a history');
  const before = readDefinition(folder, 'counter');
  const next: History = { oadHistory: '0.2', id: String(before['id']), base: { version: '1.0.0', digest: await digest(before) }, entries: [] };
  const r = await historySteps(drafts, 'counter', next, before, true, 'unreadable');
  assert.ok(r.ok);
  for (const step of r.steps) await step.write();
  const files = listing(join(folder, 'counter'));
  assert.deepEqual(files.filter((f) => f.startsWith('app.oad.history.')).map((f) => f.replace(/[0-9TZ-]+\.json$/, '')), ['app.oad.history.json', 'app.oad.history.unreadable']);
  assert.equal(r.asideName, files.find((f) => f.startsWith('app.oad.history.unreadable-')));
  assert.equal(readFileSync(join(folder, 'counter', r.asideName!), 'utf8'), 'not a history');
  assert.deepEqual(readHistoryFile(folder, 'counter'), next);
});

test('a history larger than its bound is never written, whatever made it', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  const before = readDefinition(folder, 'counter');
  const file = readFileSync(join(folder, 'counter', 'app.oad.history.json'), 'utf8');
  const entry: HistoryEntry = { version: '1.0.1', at: '2026-11-01T00:00:00Z', by: { kind: 'agent', id: 'x' }, intent: 'x'.repeat(MAX_HISTORY_BYTES), patch: [], digest: 'd' };
  const big: History = { oadHistory: '0.2', id: String(before['id']), entries: [entry] };
  for (const rolled of [false, true]) {
    const r = await historySteps(drafts, 'counter', big, before, rolled, undefined);
    assert.ok(!r.ok);
    assert.equal(r.message, `The change was not made: the history would be larger than the ${MAX_HISTORY_BYTES} bytes it holds, so nothing was written. Make the definition smaller.`);
  }
  assert.equal(readFileSync(join(folder, 'counter', 'app.oad.history.json'), 'utf8'), file);
});

test('a history with an operation the tools do not write, or of another app, is not replayed', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  const history = readHistoryFile(folder, 'counter');
  const copying = { ...history, entries: [...history.entries, { ...history.entries[0]!, patch: [{ op: 'copy' as const, from: '/state', path: '/s2' }] }] };
  writeFileSync(join(folder, 'counter', 'app.oad.history.json'), JSON.stringify(copying));
  assert.match((await drafts.undoDraft({ name: 'counter', by: AGENT }) as { message: string }).message, /an operation the tools do not write/);
  writeFileSync(join(folder, 'counter', 'app.oad.history.json'), JSON.stringify({ ...history, id: 'com.example.other' }));
  assert.match((await drafts.undoDraft({ name: 'counter', by: AGENT }) as { message: string }).message, /belongs to an app with another id/);
});

test('after a history was started again, there is nothing to take back, and the words say why: not that the app was never changed', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  await created(drafts);
  const file = join(folder, 'counter', 'app.oad.history.json');
  for (const [how, words] of [
    ['unreadable', /^There is nothing to take back: the history of "counter" was started again from the file as it stood, because the earlier history could not be read, and the file as it stood then is where it starts\. The earlier history is kept beside it; a change made before then cannot be taken back with these tools\.$/],
    ['missing', /^There is nothing to take back: "counter" had no history, so one was started from the file as it stood, and that is where it starts\. A change made before then cannot be taken back with these tools\.$/],
  ] as const) {
    if (how === 'unreadable') writeFileSync(file, 'not a history');
    else rmSync(file);
    const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: how }], intent: how, by: AGENT });
    assert.ok(changed.ok && changed.historyStarted?.why === how, JSON.stringify(changed).slice(0, 300));
    assert.ok((await drafts.undoDraft({ name: 'counter', by: AGENT })).ok);
    const r = await drafts.undoDraft({ name: 'counter', by: AGENT });
    assert.ok(!r.ok);
    assert.match(r.message, words);
    assert.doesNotMatch(r.message, /has not been changed since it was created/);
  }
});
