/**
 * A person's languages reach their session: a page says them with its
 * locale in the address of its stream, the host checks each, gives them to
 * that person's session on that device, and tells the page the language the
 * session shows the app in and the app's name in it. The person's choice of
 * language travels the same way and is set with `POST language`. A page
 * that says none has the host's own (`languages`, else the machine's
 * locale), and an agent's session has none, so it reads the app's default
 * language. An app without `localization` is unchanged. Pages without a
 * browser here; the page in a real browser is in languages-browser.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { NO_ABILITIES, abilitiesSaid, approveInTerminal, runApp } from '../src/index.ts';
import type { RunningApp, RunOptions } from '../src/index.ts';
import { hostPlace, languagesSaid, placeOf, placeSaid } from '../src/place.ts';
import { terminalText } from '../src/text.ts';
import { HeadlessPage, byId, logger, tempDir, writeApp } from './helpers.ts';
import type { HostMessage } from './helpers.ts';
import { LANGUAGES_STRINGS, languagesApp } from './languages-app.ts';

const EN = LANGUAGES_STRINGS.en;
const AR = LANGUAGES_STRINGS.ar;
const JA = LANGUAGES_STRINGS.ja;

async function start(t: { after(fn: () => void | Promise<void>): void }, options: Partial<RunOptions> = {}, definition: unknown = languagesApp()): Promise<{ running: RunningApp; lines: string[]; dir: string }> {
  const dir = tempDir(t);
  const { lines, log } = logger();
  const running = await runApp({ definition: writeApp(dir, definition), data: join(dir, 'data'), log, ...options });
  t.after(() => running.close());
  return { running, lines, dir };
}

/** Opens a page that says `says` after what it can do, answers the sheet allowing everything, and waits for the app. */
async function open(t: { after(fn: () => void | Promise<void>): void }, url: string, says: string): Promise<{ page: HeadlessPage; sheets: HostMessage[] }> {
  const page = await HeadlessPage.open(url, says);
  t.after(() => page.close());
  const sheets: HostMessage[] = [];
  await page.waitFor(() => page.open('approve').length > 0 || page.status?.['state'] === 'ready', 20_000, 'the sheet or the app');
  for (const req of page.open('approve')) {
    sheets.push(req);
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await page.answer(req['id'], answer);
  }
  await page.ready();
  return { page, sheets };
}

function connection(page: HeadlessPage): Record<string, unknown> {
  const first = page.arrivals.find((a) => a.event === 'connection');
  return first === undefined ? {} : (JSON.parse(first.data) as Record<string, unknown>);
}

function said(page: HeadlessPage): string {
  return String(byId(page.tree(), 'said').props['value']);
}

function shownText(page: HeadlessPage, id: string): string {
  return String(byId(page.tree(), id).props['value']);
}

test('a page says its languages after its locale, separated by commas, and a chosen language after a tilde; each tag is checked as the locale is', () => {
  assert.deepEqual(placeSaid(['ar-EG,ar,en-US', 'Africa', 'Cairo']), { timezone: 'Africa/Cairo', locale: 'ar-EG', languages: ['ar-EG', 'ar', 'en-US'] });
  assert.deepEqual(placeSaid(['ja-JP,en-US~ar', 'Asia', 'Tokyo']), { timezone: 'Asia/Tokyo', locale: 'ja-JP', languages: ['ja-JP', 'en-US'], language: 'ar' });
  assert.deepEqual(placeSaid(['de-DE~ar', 'Europe', 'Berlin']), { timezone: 'Europe/Berlin', locale: 'de-DE', language: 'ar' }, 'one tag is the locale alone');
  assert.deepEqual(languagesSaid('ar-EG,ar_EG,en,de-de,x,fr'), { locale: 'ar-EG', languages: ['ar-EG', 'en', 'fr'] }, 'a tag that does not pass is left out');
  assert.deepEqual(languagesSaid('bad_tag,fr-FR'), { languages: ['fr-FR'] }, 'no locale when the first does not pass');
  assert.deepEqual(languagesSaid('fr-FR~ar_EG'), { locale: 'fr-FR' }, 'a choice that does not pass is ignored');
  assert.deepEqual(languagesSaid('aa,ab,ac,ad,ae,af,ak,am,an,ar').languages, ['aa', 'ab', 'ac', 'ad', 'ae', 'af', 'ak', 'am'], 'at most eight are read');
  assert.deepEqual(languagesSaid('fr-FR,fr-FR,fr'), { locale: 'fr-FR', languages: ['fr-FR', 'fr'] });
  assert.deepEqual(languagesSaid(`${'en,'.repeat(200)}en`), {}, 'a segment far too long is not read');
  const own = hostPlace(['ar']);
  assert.deepEqual(own.languages, ['ar']);
  assert.deepEqual(placeOf({}, own).languages, ['ar'], 'a page that says nothing has the host’s languages');
  assert.equal(placeOf({ locale: 'de-DE' }, own).languages, undefined, 'a page that says its locale has its own: the locale alone');
  assert.equal(hostPlace().languages, undefined, 'without languages given, the host has its locale alone');
});

test('a page that says Arabic first gets the app in Arabic: the session, the name in the first event; a key only English has stays English', async (t) => {
  const { running } = await start(t);
  const { page, sheets } = await open(t, running.url, 'notify/ar-EG,ar,en-US/Africa/Cairo');
  assert.match(said(page), /^language ar direction rtl locale ar-EG end$/);
  assert.equal(shownText(page, 'welcome'), 'مرحبًا بعودتك يا \u2068Ana\u2069', 'the inserted value is kept in one piece');
  assert.equal(shownText(page, 'nights'), '\u2068٣\u2069 ليالٍ', 'the plural form and the digits of ar-EG, kept in one piece');
  assert.equal(shownText(page, 'only'), EN.onlyEnglish, 'the key only English has');
  const first = connection(page);
  assert.deepEqual(first['shown'], { language: 'ar', direction: 'rtl', name: AR.appName });
  assert.deepEqual((first['place'] as { languages?: unknown }).languages, ['ar-EG', 'ar', 'en-US']);
  assert.equal(page.tree().views[0]?.title, AR.appName, 'the view title');
  // The owner's session is loaded as the host starts, before any page, in the host's own languages (this machine's
  // here), so the sheet it asks as it opens is in them; the session then follows the page.
  assert.equal(sheets.length, 1);
  const meta = sheets[0]!['meta'] as Record<string, unknown>;
  assert.deepEqual([meta['name'], meta['nameLanguage']], [EN.appName, 'en']);
  assert.equal(running.name, EN.appName, 'the name the host prints is in its own languages');
});

test('the sheet the owner is asked as the app opens is in the host’s own languages, and says the language of each text it carries', async (t) => {
  const { running } = await start(t, { languages: ['ar-EG'] });
  const { page, sheets } = await open(t, running.url, 'notify/ar-EG/Africa/Cairo');
  assert.equal(sheets.length, 1);
  const meta = sheets[0]!['meta'] as Record<string, unknown>;
  assert.deepEqual([meta['name'], meta['nameLanguage'], meta['description'], meta['descriptionLanguage']], [AR.appName, 'ar', AR.appAbout, 'ar']);
  const request = (sheets[0]!['requests'] as Record<string, unknown>[])[0]!;
  assert.deepEqual([request['reason'], request['language']], [AR.reason, 'ar']);
  assert.match(said(page), /^language ar direction rtl locale ar-EG end$/);
});

test('a page that can do nothing with the device says so and still says its place: the app in its language, and no ability noted', async (t) => {
  assert.equal(abilitiesSaid('-'), NO_ABILITIES);
  assert.equal(abilitiesSaid('-+notify'), undefined, 'not beside an ability');
  assert.equal(abilitiesSaid(''), undefined);
  const { running, lines } = await start(t);
  const { page } = await open(t, running.url, '-/ja-JP,ja,en-US~ar/Asia/Tokyo');
  assert.match(said(page), /^language ar direction rtl locale ar-JP end$/, 'the languages, and the choice after the tilde');
  const place = connection(page)['place'] as { languages?: unknown; timezone?: unknown };
  assert.deepEqual([place.languages, place.timezone], [['ja-JP', 'ja', 'en-US'], 'Asia/Tokyo']);
  assert.equal(lines.some((l) => /^a page of .* can /.test(l)), false, 'nothing is noted of a page that can do nothing');
});

test('a page that says German gets English, its default, with the numbers of en-DE', async (t) => {
  const { running } = await start(t);
  const { page } = await open(t, running.url, 'notify/de-DE,de/Europe/Berlin');
  assert.match(said(page), /^language en direction ltr locale en-DE end$/);
  assert.equal(shownText(page, 'welcome'), 'Welcome back, Ana');
  assert.equal(shownText(page, 'nights'), '3 nights');
  assert.equal(shownText(page, 'figure'), new Intl.NumberFormat('en-DE').format(1234567));
  assert.deepEqual(connection(page)['shown'], { language: 'en', direction: 'ltr', name: EN.appName });
});

test('a chosen language moves the living session and its other pages; a stream that says it keeps it; null follows the person again', async (t) => {
  const { running } = await start(t);
  const { page } = await open(t, running.url, 'notify/ja-JP,en-US/Asia/Tokyo');
  assert.match(said(page), /^language ja direction ltr locale ja-JP end$/);
  assert.equal(shownText(page, 'welcome'), 'おかえりなさい、\u2068Ana\u2069さん'.replace(/[\u2068\u2069]/g, ''), 'a value inside a left-to-right text with no right-to-left character is not wrapped');
  const other = await HeadlessPage.open(running.url, 'notify/ja-JP,en-US/Asia/Tokyo');
  t.after(() => other.close());
  await other.ready();
  const res = await page.post('language', JSON.stringify({ language: 'ar' }));
  assert.equal(res.status, 200);
  const answer = JSON.parse(res.body) as Record<string, unknown>;
  assert.deepEqual(answer['shown'], { language: 'ar', direction: 'rtl', name: AR.appName });
  assert.equal((answer['place'] as { language?: unknown }).language, 'ar');
  await page.treeWhere(() => /^language ar direction rtl locale ar-JP end$/.test(said(page)));
  await other.waitFor(() => other.host.some((m) => m.type === 'place' && (m['shown'] as { language?: unknown } | undefined)?.language === 'ar'), 10_000, 'the other page told the language');
  // A stream that connects again saying the choice keeps it.
  page.close();
  other.close();
  const again = await HeadlessPage.open(running.url, 'notify/ja-JP,en-US~ar/Asia/Tokyo');
  t.after(() => again.close());
  await again.ready();
  assert.match(said(again), /^language ar direction rtl /);
  assert.equal(shownText(again, 'nights'), '\u20683\u2069 ليالٍ', 'the Arabic form, with the digits of the region of the person, as ar-JP writes them');
  const back = await again.post('language', JSON.stringify({ language: null }));
  assert.equal(back.status, 200);
  await again.treeWhere(() => /^language ja direction ltr locale ja-JP end$/.test(said(again)));
  assert.equal(shownText(again, 'nights'), '3泊');
  assert.equal(JA.nights, '{count}泊');
  // A value that is not a tag is refused, and changes nothing.
  for (const bad of ['ar_EG', 7, '<b>', 'x'.repeat(40)]) assert.equal((await again.post('language', JSON.stringify({ language: bad }))).status, 400, String(bad));
  assert.match(said(again), /^language ja /);
  // A tag the app does not carry is taken by the runtime as no choice.
  assert.equal((await again.post('language', JSON.stringify({ language: 'fr' }))).status, 200);
  await again.treeWhere(() => /^language ja /.test(said(again)));
});

test('a page that says nothing has the host’s own languages: oad run --language, which also names the app in the terminal', async (t) => {
  const { running } = await start(t, { languages: ['ar'] });
  assert.equal(running.name, AR.appName, 'the name the host prints');
  const { page } = await open(t, running.url, 'notify');
  assert.match(said(page), /^language ar direction rtl /);
  // A page that says its own languages has them, not the host's.
  const german = await HeadlessPage.open(running.url, 'notify/de-DE/Europe/Berlin');
  t.after(() => german.close());
  await german.ready();
  await german.treeWhere(() => /^language en /.test(said(german)));
});

test('an agent’s session reads the app’s default language whatever the languages of the host and its pages, and so do its manifest and tools', async (t) => {
  const { running } = await start(t, { languages: ['ar-EG'], agent: true, timeouts: { approvalMs: 10_000 } });
  await open(t, running.url, 'notify/ar-EG/Africa/Cairo');
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  const instructions = client.getInstructions() ?? '';
  assert.equal(instructions, `${EN.appName}: ${EN.appAbout}\n\n${EN.agentHelp}`);
  assert.doesNotMatch(instructions, /=t\(|[؀-ۿ]/);
  const manifest = await client.readResource({ uri: (await client.listResources()).resources.find((r) => r.name === 'manifest')!.uri });
  const text = String((manifest.contents[0] as { text?: unknown }).text);
  assert.ok(text.includes(JSON.stringify(EN.appName)), 'the manifest names the app in its default language');
  assert.doesNotMatch(text, /=t\(|[؀-ۿ]/);
  // The agent's own session works in the default language: what it reads of a text the app puts together is English.
  const greeting = await client.readResource({ uri: (await client.listResources()).resources.find((r) => r.name === 'greeting')!.uri });
  assert.equal(JSON.parse(String((greeting.contents[0] as { text?: unknown }).text)), 'Welcome back, Ana');
  const tool = (await client.listTools()).tools.find((x) => x.name === 'addNight');
  assert.ok(tool?.description?.startsWith(EN.addNight), tool?.description);
});

test('the terminal sheet reads the host’s own languages, and prints no isolate and no direction mark', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, languagesApp());
  let out = '';
  const output = new PassThrough();
  output.on('data', (c: Buffer) => (out += c.toString('utf8')));
  const r = await approveInTerminal({ definition: path, data: join(dir, 'data'), approveAll: true, output, languages: ['ar'] });
  assert.equal(r.ok, true);
  assert.ok(out.includes(JSON.stringify(AR.appName)), out);
  assert.ok(out.includes(AR.reason), out);
  assert.doesNotMatch(out, /[\u200e\u200f\u061c\u2066-\u2069]/);
});

test('text for a terminal keeps the joiners and removes direction marks and isolates', () => {
  assert.equal(terminalText('می\u200cخواهم \u2068Ana\u2069 \u200f👩\u200d💻'), 'می\u200cخواهم Ana 👩\u200d💻');
  assert.equal(terminalText('a\u200bb\u202ec\u2066d\u061ce\u200ef'), 'abcdef');
});

test('an app without localization is unchanged: no languages and no shown language said back, and the session’s env as before', async (t) => {
  const { running } = await start(t, {}, languagesApp(false));
  const { page } = await open(t, running.url, 'notify/ar-EG,ar,en-US/Africa/Cairo');
  assert.match(said(page), /^language null direction ltr locale ar-EG end$/);
  assert.equal(connection(page)['shown'], undefined);
  assert.equal(running.name, EN.appName);
  const old = await HeadlessPage.open(running.url, 'notify/de-DE/Europe/Berlin');
  t.after(() => old.close());
  await old.ready();
  assert.deepEqual(connection(old)['place'], { timezone: 'Europe/Berlin', locale: 'de-DE' }, 'a page of an earlier build is told what it was told before');
});
