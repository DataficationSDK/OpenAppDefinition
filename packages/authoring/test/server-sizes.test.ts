/**
 * An app at the default limit, 2621440 bytes as compact JSON, the size every
 * host accepts: one byte under is created, changed, taken back, opened and
 * imported through the tools; one byte over is refused in words that say
 * its size and the limit.
 */
import { test } from 'node:test';
import { DEFAULT_DEFINITION_BYTES } from '../src/sizes.ts';
import { roundAtLimit } from './server-sizes-fixtures.ts';

test('at the default limit: one byte under is created, changed, taken back, opened and imported; one byte over is refused with its size and the limit', { timeout: 100_000 }, async (t) => {
  await roundAtLimit(t, DEFAULT_DEFINITION_BYTES, false);
});
