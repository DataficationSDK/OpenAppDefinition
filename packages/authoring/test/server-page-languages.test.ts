/**
 * `app_view` takes the person's place and their choice of language from
 * the page: each input checked against its shape before the road is
 * reached, an empty choice read as "follow my own languages", the choice
 * the road keeps said in the answer, and none of the values written into
 * the record of calls.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppRoad, ViewInput } from '../src/app-road.ts';
import { PAGE_KEY_CHARS } from '../src/page-handle.ts';
import type { PageHandles } from '../src/page-handle.ts';
import { PAGE_INPUT_SCHEMAS, createPageTools, pageCallRecord } from '../src/server-page-tools.ts';

const KEY = 'k'.repeat(PAGE_KEY_CHARS);
const HELLO = '{"v":2,"type":"hello"}';

function tools(chosen?: string): { call: ReturnType<typeof createPageTools>['call']; seen: ViewInput[] } {
  const seen: ViewInput[] = [];
  const road = {
    view: async (_name: string, input: ViewInput) => {
      seen.push(input);
      return { ok: true, state: 'running', epoch: 'e1', version: '1.0.0', current: true, ...(chosen === undefined ? {} : { chosen }), mark: { link: 1, changes: 0 } };
    },
  } as unknown as AppRoad;
  const handles = { checkKey: async (k: unknown) => k === KEY, check: async () => ({ ok: true, name: 'trip', newest: true }) } as unknown as PageHandles;
  return { call: createPageTools({ road, handles }).call, seen };
}

test('app_view gives the road the place a page says when it begins a session, and the choice it says, an empty one as none; the answer says the choice the road keeps', async () => {
  const t = tools('ar');
  const begun = await t.call('app_view', { key: KEY, handle: 'h', since: -1, message: HELLO, languages: ['ja-JP', 'en-US'], timeZone: 'Asia/Tokyo' });
  assert.equal(begun.result.isError, undefined);
  assert.deepEqual(t.seen[0], { since: -1, message: HELLO, place: { languages: ['ja-JP', 'en-US'], timeZone: 'Asia/Tokyo' } });
  assert.equal(begun.result.structuredContent?.['chosen'], 'ar');
  assert.equal(begun.idle, false);
  await t.call('app_view', { key: KEY, handle: 'h', since: 3, language: 'ar' });
  assert.deepEqual(t.seen[1], { since: 3, language: 'ar' });
  const cleared = await t.call('app_view', { key: KEY, handle: 'h', since: 3, language: '' });
  assert.deepEqual(t.seen[2], { since: 3, language: null });
  assert.equal(cleared.idle, false, 'a choice is not an idle poll');
  const poll = await t.call('app_view', { key: KEY, handle: 'h', since: 3 });
  assert.deepEqual(t.seen[3], { since: 3 });
  assert.equal(poll.idle, true);
});

test('app_view refuses a place or a choice of another shape before the road is reached', async () => {
  const t = tools();
  const bad = [
    { languages: [] },
    { languages: Array.from({ length: 9 }, (_, i) => `en-${String(i).padStart(3, '0')}`) },
    { languages: ['ja_JP'] },
    { languages: ['ja', 'ja'] },
    { languages: 'ja' },
    { languages: ['x'.repeat(36)] },
    { timeZone: '' },
    { timeZone: 'Asia Tokyo' },
    { timeZone: 'A/B/C/D' },
    { timeZone: 'x'.repeat(65) },
    { language: 'ja jp' },
    { language: null },
    { language: 'x'.repeat(36) },
  ];
  for (const extra of bad) {
    const r = await t.call('app_view', { key: KEY, handle: 'h', since: -1, ...extra });
    assert.equal(r.result.isError, true, JSON.stringify(extra));
    assert.equal(r.result.structuredContent?.['refused'], 'bad-message', JSON.stringify(extra));
  }
  assert.equal(t.seen.length, 0);
  const schema = PAGE_INPUT_SCHEMAS.app_view as { properties: Record<string, Record<string, unknown>> };
  assert.equal(schema.properties['languages']!['maxItems'], 8);
  assert.equal(schema.properties['timeZone']!['maxLength'], 64);
  assert.equal(schema.properties['language']!['maxLength'], 35);
});

test('the record of a call names none of the languages, the time zone or the choice a page said', async () => {
  const t = tools('ar');
  const args = { key: KEY, handle: 'h', since: -1, message: HELLO, languages: ['ja-JP', 'ar-EG'], timeZone: 'Asia/Tokyo', language: 'ar' };
  const done = await t.call('app_view', args);
  const line = JSON.stringify(pageCallRecord({ tool: 'app_view', args, arrived: 0, ended: 1, done }));
  for (const said of ['ja-JP', 'ar-EG', 'Asia/Tokyo', '"ar"', 'chosen']) assert.ok(!line.includes(said), `${said} in ${line}`);
});
