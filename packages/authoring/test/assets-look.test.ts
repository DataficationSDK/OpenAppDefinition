/**
 * A look at a draft that shows its pictures: the draft's own picture and a
 * part's picture each reach the look, so the look names no problem with
 * either, neither an address it was not allowed to load nor a picture
 * without its bytes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from './server-helpers.ts';
import { png } from './assets-fixtures.ts';
import { boardWithBadge } from './assets-page-fixtures.ts';

test('a look at a draft shows its own picture and the picture of its part, and names no problem with either', async (t) => {
  const c = await connected(t, { screen: false });
  await boardWithBadge(c.call, png(30, 20, [20, 40, 220]), png(12, 12, [220, 40, 20]));
  const looked = await c.call('look_at_app', { name: 'board' });
  assert.equal(looked.isError, false, looked.text);
  t.diagnostic(looked.text.slice(0, 1500));
  assert.doesNotMatch(looked.text, /not allowed to load/);
  assert.doesNotMatch(looked.text, /has no bytes here/);
  assert.doesNotMatch(looked.text, /alternative is shown/);
});
