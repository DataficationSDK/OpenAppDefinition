/**
 * The page that paints the app that runs on this computer, for an app that
 * carries its texts in several languages: the call that begins a session
 * says the person's languages and time zone, the strip's entry offers the
 * app's languages and marks the choice the tools keep, a choice goes to
 * the tools in a call of its own, and another locale from the host begins
 * a session that says it. An app that carries no languages says nothing of
 * the person's place and has no entry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_KEY, hostContext, screenData } from './screen-frame-fakes.ts';
import { argsOf, livePage, pass, running, tree } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';

const HELLO = '{"v":2,"type":"hello"}';
const LOCALIZED = { oad: '0.2', name: 'Trip', localization: { default: 'en', strings: { en: {}, ar: {}, ja: {} } } };

const shownIn = (revision: number, language: string, direction = 'ltr'): Record<string, unknown> => ({ ...tree(revision), language, direction, locale: language, languages: ['en', 'ar', 'ja'] });

function entry(p: LivePage): { face: string | null; value: string; options: string[] } | null {
  const e = p.screen.chrome.caption.querySelector('.oad-screen-language');
  const s = e?.querySelector('select') as HTMLSelectElement | null | undefined;
  if (e === null || e === undefined || s === null || s === undefined) return null;
  return { face: e.querySelector('.oad-screen-language-name')!.textContent, value: s.value, options: [...s.options].map((o) => o.textContent ?? '') };
}

test('for an app that carries languages, the first call says the person\'s languages and time zone, and the entry offers the app\'s languages with the one shown on its face', async (t) => {
  const p = await livePage(t, { data: screenData({ definition: LOCALIZED }) });
  const first = argsOf(p.calls()[0]);
  assert.equal((first['languages'] as string[])[0], 'en-US');
  assert.ok((first['languages'] as string[]).length <= 8);
  assert.equal(first['timeZone'], 'America/New_York');
  assert.equal(first['message'], HELLO);
  p.answer(p.calls()[0]!.id, running({ tree: shownIn(4, 'ja') }));
  await pass(p, 20);
  assert.deepEqual(entry(p), { face: '日本語', value: '', options: ['Match my device', 'English', 'العربية', '日本語'] });
  const buttons = [...p.screen.chrome.caption.querySelector('.oad-screen-buttons')!.children].map((c) => c.className || c.textContent);
  assert.deepEqual(buttons, ['oad-screen-language', 'Download', 'Open in browser', 'Expand']);
});

test('a choice from the entry goes to the tools alone in a call of its own; the answer marks the choice the tools keep, and the face follows the tree', async (t) => {
  const p = await livePage(t, { data: screenData({ definition: LOCALIZED }) });
  p.answer(p.calls()[0]!.id, running({ tree: shownIn(4, 'ja') }));
  await pass(p, 20);
  const before = p.calls().length;
  const select = p.screen.chrome.caption.querySelector('.oad-screen-language select') as HTMLSelectElement;
  select.value = 'ar';
  select.dispatchEvent(new p.host.window.Event('change') as unknown as Event);
  await pass(p, 0);
  const chose = p.calls().slice(before).find((c) => argsOf(c)['language'] !== undefined)!;
  assert.equal(argsOf(chose)['language'], 'ar');
  assert.equal(argsOf(chose)['message'], undefined);
  assert.equal(argsOf(chose)['languages'], undefined, 'the place is said only when a session begins');
  p.answer(chose.id, running({ chosen: 'ar', tree: shownIn(5, 'ar', 'rtl') }));
  await pass(p, 20);
  assert.equal(entry(p)!.value, 'ar');
  assert.equal(entry(p)!.face, 'العربية');
  // Match my device: an empty choice; an answer that says no choice marks Match my device.
  select.value = '';
  select.dispatchEvent(new p.host.window.Event('change') as unknown as Event);
  await pass(p, 0);
  const cleared = p.calls().filter((c) => argsOf(c)['language'] === '').at(-1)!;
  p.answer(cleared.id, running({ tree: shownIn(6, 'ja') }));
  await pass(p, 20);
  assert.equal(entry(p)!.value, '');
  assert.equal(entry(p)!.face, '日本語');
});

test('another locale from the chat\'s host begins a session whose hello says the person\'s languages anew', async (t) => {
  const p = await livePage(t, { data: screenData({ definition: LOCALIZED }) });
  p.answer(p.calls()[0]!.id, running({ tree: shownIn(4, 'en') }));
  await pass(p, 20);
  const before = p.calls().length;
  p.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { ...hostContext(), locale: 'ar-EG', timeZone: 'Africa/Cairo' } });
  await pass(p, 20);
  const hello = p.calls().slice(before).find((c) => argsOf(c)['message'] === HELLO);
  assert.ok(hello !== undefined, 'a new session begins');
  assert.equal((argsOf(hello)['languages'] as string[])[0], 'ar-EG');
  assert.equal(argsOf(hello)['timeZone'], 'Africa/Cairo');
});

test('an app that carries no languages says nothing of the person\'s place, has no entry, and another locale from the host begins no session', async (t) => {
  const p = await livePage(t);
  const first = argsOf(p.calls()[0]);
  assert.equal(first['languages'], undefined);
  assert.equal(first['timeZone'], undefined);
  p.answer(p.calls()[0]!.id, running({ tree: tree(4) }));
  await pass(p, 20);
  assert.equal(entry(p), null);
  assert.equal(p.screen.chrome.caption.querySelector('.oad-screen-language'), null);
  const before = p.calls().length;
  p.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { ...hostContext(), locale: 'ar-EG' } });
  await pass(p, 20);
  assert.equal(p.calls().slice(before).some((c) => argsOf(c)['message'] === HELLO || argsOf(c)['languages'] !== undefined), false);
});

test('the bridge lets app_view say the person\'s place and choice only in their shapes, and posts nothing else', async (t) => {
  const p = await livePage(t);
  const bridge = p.screen.bridge;
  const id = p.calls()[0]!.id;
  const call = (args: Record<string, unknown>) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'app_view', arguments: { key: TEST_KEY, handle: 'h-1', since: -1, ...args } } });
  for (const ok of [{ languages: ['ja-JP', 'en'] }, { timeZone: 'America/Argentina/Buenos_Aires' }, { language: 'ar' }, { language: '' }]) assert.equal(bridge.send(call(ok)), true, JSON.stringify(ok));
  const before = p.host.sent.length;
  for (const bad of [{ languages: [] }, { languages: 'ja' }, { languages: Array.from({ length: 9 }, () => 'en') }, { languages: ['ja JP'] }, { timeZone: 'A/B/C/D' }, { timeZone: 7 }, { language: null }, { language: 'x'.repeat(36) }]) {
    assert.equal(bridge.send(call(bad)), false, JSON.stringify(bad));
  }
  assert.equal(p.host.sent.length, before);
});
