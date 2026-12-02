/**
 * The road gives the app's host where the person who reads the chat page
 * is, as a browser page does: their languages and time zone in the address
 * of the link's stream, and the language they chose for the app by `POST
 * language`. The choice is kept for the app while the process runs, said
 * in every answer, and given to every link opened after; the last page that
 * said its place decides. With the real app of an app in English, Arabic
 * and Japanese.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RoadRefusal, ViewAnswer } from '../src/app-road.ts';
import { MAX_PLACE_LANGUAGES, placeProblem, tagSaid } from '../src/app-road.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { HELLO, createDraft, eventually, inThisProcess, running, textsOf } from './server-owner-helpers.ts';
import type { Here } from './server-owner-helpers.ts';
import { languagesApp } from '../../web/test/languages-fixture.ts';

type Running = Extract<ViewAnswer, { state: 'running' }>;

const languageOf = (a: Running): unknown => (a.tree as { language?: unknown } | undefined)?.language;

/** Opens the app where the person said they are, answers the host's permission request as the person, and gives the first answer with a tree. */
async function opened(h: Here, place: { languages?: string[]; timeZone?: string }): Promise<Running> {
  const first = running(await h.road.view('trip', { since: -1, message: HELLO, start: true, place }));
  const request = (first.host ?? []).find((m) => (m as { type?: string }).type === 'request') as { id: string } | undefined;
  if (request !== undefined) assert.deepEqual(await h.road.answer('trip', request.id, { tellMe: {} }), { ok: true });
  let found: Running | undefined;
  await eventually(async () => {
    const a = running(await h.road.view('trip', { since: -1, message: HELLO, place }));
    if (a.tree === undefined || !/Trip|旅行|رحل/.test(textsOf(a.tree) + JSON.stringify(a.tree))) return false;
    found = a;
    return true;
  }, 'the app to open once allowed');
  return found!;
}

/** Polls until the app's tree is shown in `language`. */
async function shownIn(h: Here, language: string, since: number): Promise<Running> {
  let found: Running | undefined;
  await eventually(async () => {
    const a = running(await h.road.view('trip', { since }));
    if (a.tree === undefined || languageOf(a) !== language) return false;
    found = a;
    return true;
  }, `the app in ${language}`);
  return found!;
}

const refusedCode = (a: ViewAnswer | RoadRefusal): string | undefined => (a.ok ? undefined : a.code);

test('the page says the person is Japanese: the app opens in Japanese; their choice of Arabic moves it at once, is said in each answer and kept for a page that begins again; Match my device returns', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'trip', languagesApp());
  const ja = await opened(h, { languages: ['ja-JP', 'en-US'], timeZone: 'Asia/Tokyo' });
  assert.equal(languageOf(ja), 'ja');
  assert.match(textsOf(ja.tree), /おかえりなさい/);
  assert.equal(ja.chosen, undefined, 'no choice yet');

  const chose = running(await h.road.view('trip', { since: ja.revision!, language: 'ar' }));
  assert.equal(chose.chosen, 'ar');
  // The host tells every page of the person's where the session runs now: the time zone the page said.
  const ar = await shownIn(h, 'ar', ja.revision!);
  assert.equal((ar.tree as { direction?: string }).direction, 'rtl');
  assert.match(textsOf(ar.tree), /مرحبًا بعودتك يا/);
  assert.equal(ar.chosen, 'ar');
  const said = [...(chose.host ?? []), ...(ar.host ?? [])].find((m) => (m as { type?: string }).type === 'place') as { timezone?: string; language?: string } | undefined;
  assert.equal(said?.timezone, 'Asia/Tokyo');
  assert.equal(said?.language, 'ar');

  // A page that begins a session without saying a choice is given the one kept for the app.
  const again = running(await h.road.view('trip', { since: -1, message: HELLO, place: { languages: ['ja-JP', 'en-US'], timeZone: 'Asia/Tokyo' } }));
  assert.equal(languageOf(again), 'ar');
  assert.equal(again.chosen, 'ar');

  // Another place, said by a page that begins a session: the link opens again where it says; the choice still decides.
  const moved = running(await h.road.view('trip', { since: -1, message: HELLO, place: { languages: ['en-US'], timeZone: 'Europe/Berlin' } }));
  assert.equal(languageOf(moved), 'ar');
  assert.equal(moved.epoch, ja.epoch, 'the same start of the app: a page does not begin again for it');

  // Match my device: the choice is cleared, and the app follows the place said last.
  const cleared = running(await h.road.view('trip', { since: moved.revision!, language: null }));
  assert.equal(cleared.chosen, undefined);
  const en = await shownIn(h, 'en', moved.revision!);
  assert.match(textsOf(en.tree), /Welcome back, Ana/);
});

test('what a page says of its place and choice is checked: a list too long, a tag of another shape, a zone of another shape and a tag not in its canonical form are refused, and nothing is kept of them', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'trip', languagesApp());
  const many = Array.from({ length: MAX_PLACE_LANGUAGES + 1 }, (_, i) => `en-${String(i).padStart(3, '0')}`);
  assert.equal(refusedCode(await h.road.view('trip', { since: -1, place: { languages: many } })), 'bad-message');
  assert.equal(refusedCode(await h.road.view('trip', { since: -1, place: { languages: ['ja_JP'] } })), 'bad-message');
  assert.equal(refusedCode(await h.road.view('trip', { since: -1, place: { languages: ['ja', 'ja'] } })), 'bad-message');
  assert.equal(refusedCode(await h.road.view('trip', { since: -1, place: { timeZone: '../etc' } })), 'bad-message');
  assert.equal(refusedCode(await h.road.view('trip', { since: -1, place: { languages: ['ja'], other: 1 } as never })), 'bad-message');
  assert.equal(refusedCode(await h.road.view('trip', { since: -1, language: 'ja-jp' })), 'bad-message');
  assert.equal(refusedCode(await h.road.view('trip', { since: -1, language: 'x'.repeat(36) })), 'bad-message');
  // Nothing runs it: the polls start nothing, and the choice refused was not kept.
  const asleep = await h.road.view('trip', { since: -1 });
  assert.deepEqual(asleep, { ok: true, state: 'asleep' });
  assert.equal(tagSaid('ja-JP'), true);
  assert.equal(tagSaid('ja-jp'), false);
  assert.equal(placeProblem({ languages: ['ja-JP', 'en'], timeZone: 'America/Argentina/Buenos_Aires' }), undefined);
  assert.notEqual(placeProblem({ timeZone: 'A/B/C/D' }), undefined);
});

test('a page that says nothing of its place opens the app where the tools run, as before, and no answer says a choice', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'trip', languagesApp());
  const first = running(await h.road.view('trip', { since: -1, message: HELLO, start: true }));
  assert.equal(first.chosen, undefined);
  assert.equal(Object.hasOwn(first, 'chosen'), false);
});
