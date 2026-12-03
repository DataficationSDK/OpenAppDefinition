/**
 * Each bound that follows from the limit of a definition, at its edge, in
 * drafts set to hold at most 64 KiB: what is at the bound is taken, and one
 * byte or one unit of work more is refused in words that say what was too
 * large, how large it was and what the bound is.
 */
import { limitWords, sizeWords } from '../src/sizes.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { applyBounded } from '../src/drafts.ts';
import type { DraftRefusal } from '../src/drafts.ts';
import { readImportFile } from '../src/drafts-import.ts';
import { historyFits, historyText } from '../src/drafts-history.ts';
import { look } from '../src/look.ts';
import { serveAuthoringStdio } from '../src/serve.ts';
import { sizeBounds } from '../src/sizes.ts';
import { AGENT, counter, tempDrafts, tempRoot } from './drafts-fixtures.ts';

const LIMIT = 64 * 1024;
const SET = { maxDefinitionBytes: LIMIT };
const sizes = sizeBounds(LIMIT);

function refused(r: { ok: boolean }): DraftRefusal {
  assert.equal(r.ok, false, JSON.stringify(r).slice(0, 400));
  return r as DraftRefusal;
}

/** A patch of exactly `bytes` bytes as compact JSON: one test of a long text. */
function patchOf(bytes: number): unknown[] {
  const empty = JSON.stringify([{ op: 'test', path: '/meta/description', value: '' }]).length;
  return [{ op: 'test', path: '/meta/description', value: 'p'.repeat(bytes - empty) }];
}

test('a patch of the bound (twice the limit) is taken; one byte more is refused by its size', async (t) => {
  const { drafts } = await tempDrafts(t, SET);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  assert.equal(JSON.stringify(patchOf(sizes.patchBytes)).length, 128 * 1024);
  // At the bound the patch is applied: its test fails, which is not its size.
  const at = refused(await drafts.changeDraft({ name: 'counter', patch: patchOf(sizes.patchBytes), intent: 'x', by: AGENT }));
  assert.match(at.message, /^The patch was not applied: operation 0 \(test \/meta\/description\) failed/);
  const over = refused(await drafts.changeDraft({ name: 'counter', patch: patchOf(sizes.patchBytes + 1), intent: 'x', by: AGENT }));
  assert.match(over.message, /patch is 128\.1 KB as JSON, more than the 128 KB a patch may be\. Make the change in smaller steps\./);
});

test('copies of the bound (one definition) in all are taken; one byte more is refused', () => {
  // A text whose JSON is half the bound, copied twice and taken out again.
  const doc = counter({ meta: { name: 'Counter', description: 'c'.repeat(LIMIT / 2 - 2) } });
  const twice = [
    { op: 'copy', from: '/meta/description', path: '/meta/x' },
    { op: 'remove', path: '/meta/x' },
    { op: 'copy', from: '/meta/description', path: '/meta/x' },
    { op: 'remove', path: '/meta/x' },
  ] as const;
  // The document with the copy in it would pass the limit: room is made for it, so only the copies are at their bound.
  const roomy = { ...sizes, definitionBytes: 4 * LIMIT };
  assert.equal(applyBounded(doc, [...twice], roomy).ok, true);
  const third = refused(applyBounded(doc, [...twice, { op: 'copy', from: '/meta/description', path: '/meta/x' }], roomy));
  assert.equal(third.message, 'The patch was not applied: operation 4 (copy /meta/x) would copy more than 64 KB, with the copies before it, the most one patch copies. Nothing was written.');
});

test('a patch of the work bound is taken; one unit of work less as the bound refuses it for its work', () => {
  const doc = counter({ meta: { name: 'Counter', description: 'old' } });
  const patch = [{ op: 'replace', path: '/meta/description', value: 'n'.repeat(1000) }] as const;
  // The work: the members of the document and of meta copied, the new value walked and the old one walked.
  const members = Object.keys(doc).length + Object.keys(doc['meta'] as object).length;
  const work = members * 64 + (1000 + 2) + ('old'.length + 2);
  assert.equal(applyBounded(doc, [...patch], { ...sizes, patchWork: work }).ok, true);
  const r = refused(applyBounded(doc, [...patch], { ...sizes, patchWork: work - 1 }));
  assert.match(r.message, /would take more work to check than one patch may/);
});

test('a definition file, a file imported and a file looked at of the definition file bound (room for the copies it carries) are read; one byte more is refused with its size and the bound', async (t) => {
  const { folder, drafts } = await tempDrafts(t, SET);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  assert.equal(sizes.fileBytes, 3 * LIMIT + 3 * 1024 * 1024);
  assert.equal(sizes.definitionFileBytes, 2 * sizes.fileBytes);
  const over = `${sizeWords(sizes.definitionFileBytes + 1)}, more than the ${limitWords(sizes.definitionFileBytes)}`;
  const padded = (bytes: number): string => {
    const text = JSON.stringify(counter());
    return text + ' '.repeat(bytes - text.length);
  };
  const file = join(folder, 'counter', 'app.oad.json');
  writeFileSync(file, padded(sizes.definitionFileBytes));
  assert.equal((await drafts.documentFile('counter')).ok, true);
  writeFileSync(file, padded(sizes.definitionFileBytes + 1));
  assert.equal(refused(await drafts.documentFile('counter')).message, `app.oad.json of "counter" is ${over} the tools read.`);

  const { root } = tempRoot(t);
  const outside = join(root, 'given.oad.json');
  writeFileSync(outside, padded(sizes.definitionFileBytes));
  assert.equal((await readImportFile(outside, sizes.definitionFileBytes)).ok, true);
  writeFileSync(outside, padded(sizes.definitionFileBytes + 1));
  const read = await readImportFile(outside, sizes.definitionFileBytes);
  assert.equal(read.ok, false);
  assert.equal((read as { message: string }).message, `The file is ${over} import_app reads, so it was not read.`);

  // A look of drafts that hold 64 KiB reads files of their bound and no more.
  const looked = await look({ definition: outside }, { maxDefinitionBytes: LIMIT });
  assert.equal(looked.failure, `The definition file given.oad.json is ${over} a look reads.`);
  writeFileSync(outside, padded(sizes.definitionFileBytes));
  const within = await look({ definition: outside }, { maxDefinitionBytes: LIMIT });
  assert.doesNotMatch(within.failure ?? '', /a look reads/);
});

test('a definition of the limit is taken by a look and by the host it opens; one byte more is refused with its size', async (t) => {
  const { root } = tempRoot(t);
  const at = (bytes: number): string => {
    const app = counter({ meta: { name: 'Counter', description: '' } });
    (app['meta'] as { description: string }).description = 'd'.repeat(bytes - JSON.stringify(app).length);
    const path = join(root, `app-${bytes}.oad.json`);
    writeFileSync(path, JSON.stringify(app, null, 2));
    return path;
  };
  const fits = await look({ definition: at(LIMIT) }, { maxDefinitionBytes: LIMIT });
  assert.equal(fits.ok, true, fits.failure);
  const over = await look({ definition: at(LIMIT + 1) }, { maxDefinitionBytes: LIMIT });
  assert.equal(over.ok, false);
  assert.match(over.failure ?? '', /is 64\.1 KB as compact JSON, more than the 64 KB this host takes/);
});

test('a history of the bound is written; one byte less as the bound refuses it', () => {
  const history = { oadHistory: '0.2' as const, id: 'com.example.counter', entries: [] };
  const bytes = Buffer.byteLength(`${JSON.stringify(history)}\n`, 'utf8');
  assert.equal(typeof historyText(history, bytes), 'string');
  assert.equal(historyText(history, bytes - 1), undefined);
  assert.equal(historyFits(history, bytes - 1), true);
  assert.equal(historyFits(history, bytes - 2), false);
});

test('a message of the bound (a patch and a sample) is read; one byte more is answered with an error that says its size and the bound', async (t) => {
  const { drafts } = tempRoot(t);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = '';
  stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
  const served = await serveAuthoringStdio({ drafts, stdin, stdout, screen: false, recordCalls: false, maxDefinitionBytes: LIMIT });
  t.after(() => served.close());
  const answer = async (id: number | null): Promise<Record<string, unknown>> => {
    for (let i = 0; i < 400; i++) {
      const line = out.split('\n').find((l) => l !== '' && (JSON.parse(l) as { id?: unknown }).id === id);
      if (line !== undefined) return JSON.parse(line) as Record<string, unknown>;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`no answer to ${id}`);
  };
  assert.equal(sizes.messageBytes, 128 * 1024 + 2 * 1024 * 1024);
  stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'edge', version: '1.0.0' } } })}\n`);
  await answer(1);
  const exact = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_apps', arguments: {} } });
  stdin.write(`${exact}${' '.repeat(sizes.messageBytes - exact.length)}\n`);
  assert.equal((await answer(2))['error'], undefined);
  stdin.write(`${'y'.repeat(sizes.messageBytes + 1)}\n`);
  const error = (await answer(null))['error'] as { message: string };
  assert.equal(error.message, 'The message is 2.2 MB, more than the 2.1 MB this server reads, so it was not read and nothing was done. A definition is at most 64 KB and a sample at most 1 MB as JSON; make the change in smaller steps with change_app.');
});
