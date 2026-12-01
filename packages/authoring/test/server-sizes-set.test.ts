/**
 * The limit is a setting of the tool server: set lower, the tools refuse
 * more; set higher, they take more, and the look, the host and the threads
 * that work out a change take what the drafts hold.
 */
import { test } from 'node:test';
import { roundAtLimit } from './server-sizes-fixtures.ts';

test('set lower, to 64 KiB: one byte under is taken through every tool, one byte over is refused with the limit that is set', { timeout: 100_000 }, async (t) => {
  await roundAtLimit(t, 64 * 1024, true);
});

test('set higher, to 4 MiB: one byte under is taken through every tool, one byte over is refused with the limit that is set', { timeout: 100_000 }, async (t) => {
  await roundAtLimit(t, 4 * 1024 * 1024, true);
});
