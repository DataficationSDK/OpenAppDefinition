/**
 * The app that runs on this computer, shown in a chat whose person reads
 * Japanese or Arabic, in a real browser with the real tools: the page says
 * the person's languages and time zone with its calls, so the app is in
 * their language from its first picture, with their digits and times in
 * their zone whatever the tools' own; the strip's entry chooses another of
 * the app's languages, which the tools keep for the app, so the frame drawn
 * after the model changed the app shows it too; `Match my device` returns;
 * and the app follows another locale from the chat's host. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatDateText } from '../../expr/src/format.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, allowHere, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Chat, Conversation, DrawnCall, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';
import { ENTRY, chooseFromEntry } from './screen-language-entry.ts';
import type { EntryShown, Pressing } from './screen-language-entry.ts';
import { FIGURE, LANGUAGES_STRINGS, languagesApp } from '../../web/test/languages-fixture.ts';

/** A folder to keep a picture of each frame in, for a person to look at; none by default. */
const PICTURES = process.env['OAD_LANGUAGE_PICTURES'];
/** The time zone the tools run in, and the one the person's page is in: far apart, so a time shows which one it was written in. */
const TOOLS_ZONE = 'Pacific/Kiritimati';
const PAGE_ZONE = 'Asia/Tokyo';
/** An instant the test app writes as a time of day, in the zone of its session. */
const NOON_UTC = '2026-12-02T12:00:00Z';

/** The app of the languages tests, with one more text: a time of day, which its session writes in its own time zone. */
function appWithTime(): Record<string, unknown> {
  const app = languagesApp();
  const home = (app['surfaces'] as { visual: { views: { home: { body: { children: unknown[] } } } } }).visual.views.home;
  home.body.children.push({ control: 'core:text', id: 'time', props: { value: `=formatDate('${NOON_UTC}', 'time')` } });
  return app;
}

/** The app's language and direction as its region says them, the name in its bar, the value of its note field, and its texts. */
const APP = `(() => {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const find = (sel) => { for (const r of roots) { const el = r.querySelector(sel); if (el) return el; } return null; };
  const app = find('.oad-app');
  const name = find('.oad-shell-name');
  const input = find('.oad-app input');
  return { lang: app && app.getAttribute('lang'), direction: app && getComputedStyle(app).direction, name: name && name.textContent, note: input && input.value, text: app ? app.innerText : '' };
})()`;

const INPUT_AT = `(() => {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  for (const r of roots) { const el = r.querySelector('.oad-app input'); if (el) { const b = el.getBoundingClientRect(); return { x: b.left + 10, y: b.top + b.height / 2 }; } }
  return null;
})()`;

interface AppShown {
  lang: string | null;
  direction: string | null;
  name: string | null;
  note: string | null;
  text: string;
}

const appOf = (f: Frame): Promise<AppShown> => f.inFrame<AppShown>(APP);
const entryOf = (f: Frame): Promise<EntryShown | null> => f.inFrame<EntryShown | null>(ENTRY);

/** The frame as a person's keyboard reaches it. */
function keys(f: Frame): Pressing {
  return {
    inFrame: (e) => f.inFrame(e),
    pressAt: (e) => f.pressAt(e),
    async key(key, code, keyCode, text) {
      for (const type of ['keyDown', 'keyUp']) await f.input('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: keyCode, ...(text !== undefined && type === 'keyDown' ? { text } : {}) });
    },
  };
}

/** The chat's host says another locale to a frame, as a chat product whose person changed its language does. */
async function hostSays(page: Conversation, f: Frame, context: Record<string, unknown>): Promise<void> {
  await page.onTop(`post(window.__frames[${f.index}], ${JSON.stringify({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: context })})`);
}

async function picture(chat: Chat, name: string): Promise<void> {
  if (PICTURES !== undefined && PICTURES !== '') writeFileSync(join(PICTURES, `${name}.png`), await chat.screenshot());
}

/** Every tree the tools gave a frame, by the language it is shown in. */
const treeLanguages = (page: Conversation, frame: number): unknown[] =>
  page.relayed.filter((r) => r.frame === frame && r.name === 'app_view' && r.result?.structuredContent?.['tree'] !== undefined).map((r) => (r.result!.structuredContent!['tree'] as { language?: unknown }).language);

/** Two processes of the tools, in a time zone far from the page's. */
async function tools(drafts: string): Promise<{ m: Served; u: Served }> {
  const before = process.env['TZ'];
  process.env['TZ'] = TOOLS_ZONE;
  try {
    return { m: await startServer('M', drafts), u: await startServer('U', drafts) };
  } finally {
    if (before === undefined) delete process.env['TZ'];
    else process.env['TZ'] = before;
  }
}

/** Runs the chat with the browser in the page's time zone. */
async function inPageZone(fn: () => Promise<void>): Promise<void> {
  const before = process.env['TZ'];
  process.env['TZ'] = PAGE_ZONE;
  try {
    await fn();
  } finally {
    if (before === undefined) delete process.env['TZ'];
    else process.env['TZ'] = before;
  }
}

test('in a real chat that says Japanese: the app that runs is Japanese from its first picture; Arabic from the entry turns it in place, keeps what was typed, and holds for the frame drawn after the model changed the app; Match my device and another locale from the host follow', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const { m, u } = await tools(drafts);
  const args = { name: 'trip', definition: languagesApp(), intent: 'A trip planner in three languages' };
  const created: DrawnCall = { tool: 'create_app', args, result: await m.call('create_app', args) };
  assert.equal(created.result.isError, undefined, textOf(created.result));
  await inPageZone(() =>
    withChat(CHROME!, async (chat) => {
      const page = await chat.conversation(u, { context: { locale: 'ja-JP', timeZone: PAGE_ZONE } });
      const f = await page.draw(created);
      await allowHere(page, f);
      await f.waitText('おかえりなさい', 40_000);
      assert.deepEqual([...new Set(treeLanguages(page, f.index))], ['ja'], 'every tree the frame was given is Japanese');
      const first = page.relayed.find((r) => r.frame === f.index && r.name === 'app_view')!;
      assert.deepEqual(first.args['languages'], ['ja-JP', ...(first.args['languages'] as string[]).slice(1)]);
      assert.equal(first.args['timeZone'], PAGE_ZONE);
      const ja = (await entryOf(f))!;
      assert.equal(ja.face, '日本語');
      assert.equal(ja.value, '');
      assert.deepEqual(ja.options.map((o) => o.text), ['Match my device', 'English', 'العربية', '日本語']);
      assert.equal(ja.beforeDownload, true);
      assert.equal((await appOf(f)).name, LANGUAGES_STRINGS.ja.appName);
      await page.settle();
      await picture(chat, 'live-ja');

      // Something typed on the trip's own view, then Arabic from the entry.
      await f.press('旅行を開く');
      await f.waitText('メモ', 10_000);
      assert.ok(await f.pressAt(INPUT_AT));
      await f.type('京都');
      await sleep(1500);
      await chooseFromEntry(keys(f), 'العربية');
      await until('the app in Arabic', async () => (await appOf(f)).lang === 'ar', 20_000);
      const ar = await appOf(f);
      assert.equal(ar.direction, 'rtl');
      assert.equal(ar.note, '京都', 'what was typed is kept');
      assert.equal(ar.name, LANGUAGES_STRINGS.ar.appName);
      await until('the face in Arabic', async () => (await entryOf(f))?.face === 'العربية', 10_000);
      assert.equal((await entryOf(f))!.value, 'ar');
      const chose = page.relayed.find((r) => r.frame === f.index && r.args['language'] === 'ar');
      assert.equal(chose?.result?.structuredContent?.['chosen'], 'ar');
      await page.settle();
      await picture(chat, 'live-ar');

      // The model changes the app: the frame drawn under that call shows Arabic and marks it.
      const patch = { name: 'trip', patch: [{ op: 'replace', path: '/localization/strings/ar/saved', value: 'المدخر' }], intent: 'A shorter word' };
      const changed: DrawnCall = { tool: 'change_app', args: patch, result: await m.call('change_app', patch) };
      assert.equal(changed.result.isError, undefined, textOf(changed.result));
      const g = await page.draw(changed);
      await until('the new frame in Arabic', async () => (await appOf(g)).lang === 'ar', 40_000);
      await until('the new frame\'s face in Arabic', async () => (await entryOf(g))?.value === 'ar', 10_000);
      assert.equal((await entryOf(g))!.face, 'العربية');
      assert.deepEqual([...new Set(treeLanguages(page, g.index))], ['ar'], 'the new frame was never given another language');

      // Match my device: Japanese again, the chat's locale.
      await page.settle();
      await chooseFromEntry(keys(g), 'Match my device');
      await until('the app in Japanese again', async () => (await appOf(g)).lang === 'ja', 20_000);
      await until('the face in Japanese', async () => (await entryOf(g))?.face === '日本語', 10_000);
      assert.equal((await entryOf(g))!.value, '');

      // The chat's host says another locale while the app is open: the app and the face follow.
      await hostSays(page, g, { locale: 'en-US' });
      await until('the app in English', async () => (await appOf(g)).lang === 'en', 20_000);
      await until('the face in English', async () => (await entryOf(g))?.face === 'English', 10_000);
      assert.equal((await appOf(g)).name, LANGUAGES_STRINGS.en.appName);
      assert.deepEqual(page.errors(), []);
      assert.deepEqual(page.requests(), []);
    }),
  );
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});

test('in a real chat whose host says no locale, on a page in Arabic (Egypt): the app that runs is Arabic, with the digits ar-EG writes and a time in the page\'s zone, not the tools\'', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const { m, u } = await tools(drafts);
  const args = { name: 'trip', definition: appWithTime(), intent: 'A trip planner in three languages' };
  const created: DrawnCall = { tool: 'create_app', args, result: await m.call('create_app', args) };
  assert.equal(created.result.isError, undefined, textOf(created.result));
  const digits = new Intl.NumberFormat('ar-EG').format(FIGURE);
  const there = formatDateText('ar-EG', 'time', Date.parse(NOON_UTC), PAGE_ZONE);
  const tools_ = formatDateText('ar-EG', 'time', Date.parse(NOON_UTC), TOOLS_ZONE);
  assert.notEqual(there, tools_);
  await inPageZone(() =>
    withChat(
      CHROME!,
      async (chat) => {
        const page = await chat.conversation(u, { context: { locale: undefined, timeZone: undefined } });
        const f = await page.draw(created);
        await allowHere(page, f);
        await f.waitText('مرحبًا بعودتك يا', 40_000);
        const first = page.relayed.find((r) => r.frame === f.index && r.name === 'app_view')!;
        assert.equal((first.args['languages'] as string[])[0], 'ar-EG');
        assert.equal(first.args['timeZone'], PAGE_ZONE);
        const ar = await appOf(f);
        assert.equal(ar.lang, 'ar');
        assert.equal(ar.direction, 'rtl');
        assert.ok(ar.text.includes(digits), `the digits of ar-EG (${digits}) in ${ar.text}`);
        assert.ok(ar.text.includes(there), `the time in the page's zone (${there}) in ${ar.text}`);
        assert.ok(!ar.text.includes(tools_), 'not the time in the tools\' zone');
        assert.equal((await entryOf(f))!.face, 'العربية');
        await page.settle();
        await picture(chat, 'live-ar-eg');
        assert.deepEqual(page.errors(), []);
      },
      { languages: 'ar-EG' },
    ),
  );
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
