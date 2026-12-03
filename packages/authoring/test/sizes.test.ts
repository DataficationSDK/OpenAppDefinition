/**
 * The size of an app the tools take, and every bound that follows from it:
 * the numbers at the default limit, at a lower and a higher one, and sizes
 * in a person's words.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DEFINITION_BYTES, DEFAULT_SIZES, definitionLimitProblem, limitWords, sizeBounds, sizeWords } from '../src/sizes.ts';
import { MAX_DEFINITION_BYTES, MAX_DIFF_POINTERS, MAX_DOCUMENT_BYTES, MAX_HISTORY_BYTES, MAX_PATCH_COPY_BYTES, MAX_SAMPLE_BYTES } from '../src/drafts.ts';
import { MAX_IMPORT_BYTES } from '../src/drafts-import.ts';
import { MAX_INCLUDED_BYTES } from '../src/drafts-parts.ts';
import { MAX_LOOK_FILE_BYTES } from '../src/look.ts';
import { MAX_MESSAGE_BYTES } from '../src/serve.ts';

const MiB = 1024 * 1024;

test('the default limit is 2621440 bytes, the size every host accepts, and the bounds that follow from it', () => {
  assert.equal(DEFAULT_DEFINITION_BYTES, 2_621_440);
  assert.deepEqual({ ...DEFAULT_SIZES }, {
    definitionBytes: 2_621_440,
    sampleBytes: MiB,
    patchBytes: 5 * MiB,
    patchWork: 40 * MiB,
    patchCopyBytes: 2_621_440,
    diffWork: 32 * MiB,
    diffPointers: 16 * MiB,
    fileBytes: 3 * 2_621_440 + 3 * MiB,
    definitionFileBytes: 2 * (3 * 2_621_440 + 3 * MiB),
    historyBytes: 8 * MiB,
    includedBytes: 2_621_440,
    messageBytes: 7 * MiB,
  });
  // The names the package gave these bounds before are the default's own.
  assert.equal(MAX_DEFINITION_BYTES, DEFAULT_SIZES.definitionBytes);
  assert.equal(MAX_SAMPLE_BYTES, MiB);
  assert.equal(MAX_PATCH_COPY_BYTES, DEFAULT_SIZES.patchCopyBytes);
  assert.equal(MAX_DIFF_POINTERS, DEFAULT_SIZES.diffPointers);
  assert.equal(MAX_HISTORY_BYTES, DEFAULT_SIZES.historyBytes);
  assert.equal(MAX_INCLUDED_BYTES, DEFAULT_SIZES.includedBytes);
  assert.equal(MAX_MESSAGE_BYTES, DEFAULT_SIZES.messageBytes);
  assert.equal(MAX_DOCUMENT_BYTES, DEFAULT_SIZES.fileBytes);
  // A definition file has room for the copies it carries as well.
  for (const file of [MAX_IMPORT_BYTES, MAX_LOOK_FILE_BYTES]) assert.equal(file, DEFAULT_SIZES.definitionFileBytes);
});

test('a file the tools read or give out holds an app at the limit written with indentation, with 2.5 MiB of pictures', () => {
  // An app of many views written with two-space indentation is about 1.7 times its compact size.
  assert.ok(DEFAULT_SIZES.fileBytes >= Math.ceil(1.7 * DEFAULT_DEFINITION_BYTES) + 2_621_440 + 64 * 200);
  // A message holds the largest patch with the largest sample.
  assert.ok(DEFAULT_SIZES.messageBytes >= DEFAULT_SIZES.patchBytes + DEFAULT_SIZES.sampleBytes);
});

test('a lower limit and a higher one: the bounds that follow from the limit follow it, the others keep their value', () => {
  const low = sizeBounds(64 * 1024);
  assert.equal(low.definitionBytes, 64 * 1024);
  assert.equal(low.patchBytes, 128 * 1024);
  assert.equal(low.patchWork, 16 * 64 * 1024);
  assert.equal(low.patchCopyBytes, 64 * 1024);
  assert.equal(low.includedBytes, 64 * 1024);
  assert.equal(low.fileBytes, 3 * 64 * 1024 + 3 * MiB);
  assert.equal(low.messageBytes, 128 * 1024 + 2 * MiB);
  // A history keeps 8 MiB, the sample 1 MiB and a diff its absolute work, whatever the limit.
  assert.equal(low.historyBytes, 8 * MiB);
  assert.equal(low.sampleBytes, MiB);
  assert.equal(low.diffWork, 32 * MiB);
  assert.equal(low.diffPointers, 16 * MiB);
  const high = sizeBounds(4 * MiB);
  assert.equal(high.patchBytes, 8 * MiB);
  assert.equal(high.fileBytes, 15 * MiB);
  // A history holds three whole definitions once that is more than 8 MiB.
  assert.equal(high.historyBytes, 12 * MiB);
  assert.equal(high.diffWork, 32 * MiB);
  assert.equal(high.sampleBytes, MiB);
});

test('a limit is a whole number of bytes from 1 KB to 1024 MB', () => {
  for (const ok of [1024, 2_621_440, 1024 * MiB]) assert.equal(definitionLimitProblem(ok), undefined);
  for (const bad of [1023, 1024 * MiB + 1, 1.5, -1, Number.NaN, '2621440', undefined]) {
    assert.equal(definitionLimitProblem(bad), 'The largest definition must be a whole number of bytes from 1024 (1 KB) to 1073741824 (1024 MB).');
  }
  assert.throws(() => sizeBounds(10), TypeError);
});

test('sizes are said in KB or MB with one decimal at most; a size is rounded up and a limit down, so one byte over never reads as the limit', () => {
  assert.equal(limitWords(2_621_440), '2.5 MB');
  assert.equal(sizeWords(2_621_440), '2.5 MB');
  assert.equal(sizeWords(2_621_441), '2.6 MB');
  assert.equal(limitWords(2_621_439), '2.4 MB');
  assert.equal(limitWords(1024 * 1024), '1 MB');
  assert.equal(sizeWords(1024 * 1024 - 1), '1 MB');
  assert.equal(sizeWords(150 * 1024), '150 KB');
  assert.equal(sizeWords(150 * 1024 + 1), '150.1 KB');
  assert.equal(limitWords(64 * 1024), '64 KB');
  assert.equal(sizeWords(500), '0.5 KB');
  assert.equal(limitWords(1_000_000), '976.5 KB');
  assert.equal(limitWords(DEFAULT_SIZES.fileBytes), '10.5 MB');
});
