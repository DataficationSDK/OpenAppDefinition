/**
 * Front desk, driven end to end through the reference host: the sign-in book
 * at the entrance of an office, one document whose every text is carried in
 * English, Arabic and Japanese. A person whose page says English, Arabic
 * (Egypt) or Japanese reads the whole app in that language: both sections,
 * every label, option, column, chart label and message, the time each
 * visitor signed in, today's date and the year's count in the reader's own
 * digits, and in Arabic from right to left. What a person types is not
 * translated: a name in one script stays whole inside a sentence of another.
 * Counts use the plural forms of each language, the six of Arabic among
 * them. The reason of a visit is stored as a code and shown in the reader's
 * language wherever it appears, so a visitor signed in before a change of
 * language is shown in the new one; and a change of language in the middle
 * of a session keeps the visitors, the open section and what is typed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { check } from '@openappdefinition/core';
import { main } from '@openappdefinition/cli';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { exampleDefinition, shownRows, start, tempFolder, visibleNodes } from './drive.ts';
import type { Page, ResolvedSurface, TestLike, ViewNode } from './drive.ts';

const PATH = exampleDefinition('front-desk');
const TEXT = readFileSync(PATH, 'utf8');
const DEFINITION = JSON.parse(TEXT) as Record<string, unknown> & { localization: { default: string; strings: Record<string, Record<string, unknown>> } };
const STRINGS = DEFINITION.localization.strings;
/** Wednesday 2 December 2026, at noon in UTC, the zone the harness gives every page. */
const CLOCK = '2026-12-02T12:00:00Z';

/** The languages each reader's page says, as a browser lists them. */
const READERS = { en: ['en-US'], ar: ['ar-EG', 'ar'], ja: ['ja-JP', 'ja'] } as const;
type Reader = keyof typeof READERS;

/** The marks `t` puts round a value it inserts, so that it stays in one piece in a sentence of the other direction. */
const FSI = '\u2068';
const PDI = '\u2069';
const whole = (value: string): string => `${FSI}${value}${PDI}`;

/** The names the app starts with, in three scripts, and the people they visit: typed by visitors, never translated. */
const TYPED = ['Dana Whitfield', 'Priya Nair', 'ليلى حداد', 'Omar Saleh', '佐藤 健', 'Mika Tanaka'];

function open(t: TestLike, reader: Reader, more: { definition?: string } = {}) {
  return start(t, { ...(more.definition === undefined ? { example: 'front-desk' } : { definition: more.definition, sample: false }), clock: CLOCK, languages: [...READERS[reader]] });
}

const value = (page: Page, id: string): unknown => page.get(id).props['value'];
const said = (page: Page, id: string): string => String(value(page, id));

/** The rows of the day's table as a person reads them, one list of cells per row; an empty cell is ''. */
function rows(page: Page): string[][] {
  return (shownRows(page.get('visitors')) ?? []).map((r) => (r.cells ?? []).map((c) => (c.value === null || c.value === undefined ? '' : String(c.value))));
}

/** The chart's records: the category as shown, and how many visitors. */
function chart(page: Page): [string, number][] {
  return (page.get('byReason').props['items'] as { reason: string; visitors: number }[]).map((x) => [x.reason, x.visitors]);
}

/** The labels of a node's list prop, such as a choice's options or a table's columns. */
function labels(page: Page, id: string, prop: string): string[] {
  return (page.get(id).props[prop] as { label: string }[]).map((x) => x.label);
}

/** The app's name and its shown language as the page was told when it connected. */
function shown(page: Page): Record<string, unknown> {
  const first = page.headless.arrivals.find((a) => a.event === 'connection');
  return first === undefined ? {} : ((JSON.parse(first.data) as { shown?: Record<string, unknown> }).shown ?? {});
}

/** Signs a visitor in through the form, as a person does, and waits for the thanks. */
async function signIn(page: Page, name: string, visiting: string, reason: string): Promise<void> {
  if (page.view !== 'signIn') await page.chooseSection('signIn');
  assert.deepEqual(await page.input('name', name), { ok: true });
  assert.deepEqual(await page.input('visiting', visiting), { ok: true });
  assert.deepEqual(await page.input('reason', reason), { ok: true });
  assert.deepEqual(await page.submit('form'), { ok: true });
  await page.waitFor((p) => p.find('thanks') !== undefined, 'the thanks');
}

/** Presses the Sign out button of the visitor on the row of `name`. */
async function signOut(page: Page, name: string): Promise<void> {
  if (page.view !== 'today') await page.chooseSection('today');
  const index = rows(page).findIndex((r) => r[0] === name);
  assert.ok(index >= 0, `${name} is on the day's list`);
  const buttons = page.findAll({ control: 'button', where: (n) => n.props['label'] === STRINGS[page.language.language ?? 'en']!['today.signOut'] });
  // A visitor who has left has no button, so the buttons are those of the rows still open, in the order of the rows.
  const open = rows(page).map((r, i) => (r[4] === '' ? i : -1)).filter((i) => i >= 0);
  const key = buttons[open.indexOf(index)]?.key;
  assert.deepEqual(await page.press({ where: (n) => n.key === key }), { ok: true });
  await page.waitFor((p) => rows(p)[index]?.[4] !== '', `${name} signed out`);
}

/** The formatting locale's way of writing a figure, which the painter uses for a stat's value. */
const figure = (locale: string, n: number): string => new Intl.NumberFormat(locale).format(n);

test('the definition checks with no error and no warning, carries every text in three languages, and stays small enough to read', async () => {
  const registry = await loadRegistryFromDirectory(new URL('../../catalogs', import.meta.url).pathname);
  const { ok, diagnostics } = check(DEFINITION, registry);
  assert.equal(ok, true);
  assert.deepEqual(diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`), []);
  assert.ok(Buffer.byteLength(TEXT) < 25_000, `${Buffer.byteLength(TEXT)} bytes`);
  assert.equal(DEFINITION.localization.default, 'en');
  assert.deepEqual(Object.keys(STRINGS), ['en', 'ar', 'ja']);
  const keys = Object.keys(STRINGS['en']!);
  for (const language of ['ar', 'ja']) assert.deepEqual(Object.keys(STRINGS[language]!), keys, `${language} has a text for every key, in the same order`);
  let out = '';
  const code = await main(['validate', '--strict', PATH], { stdout: (t) => { out += t; }, stderr: (t) => { out += t; }, stdin: Readable.from([]), cwd: process.cwd(), isTTY: {}, env: {} });
  assert.equal(code, 0, out);
  assert.match(out, new RegExp(`en \\(the default language\\) has a text for ${keys.length} of the ${keys.length} keys`));
  assert.match(out, new RegExp(`ar has a text for ${keys.length} of the ${keys.length} keys`));
  assert.match(out, new RegExp(`ja has a text for ${keys.length} of the ${keys.length} keys`));
  assert.match(out, /definition passes \(0 errors, 0 warnings\)/);
});

test('the counts have the plural forms of each language: English one and other, Arabic all six, Japanese one text', () => {
  for (const key of ['today.present', 'today.left']) {
    assert.deepEqual(Object.keys((STRINGS['en']![key] as { forms: object }).forms), ['one', 'other'], key);
    assert.deepEqual(Object.keys((STRINGS['ar']![key] as { forms: object }).forms), ['zero', 'one', 'two', 'few', 'many', 'other'], key);
    assert.equal(typeof STRINGS['ja']![key], 'string', key);
  }
});

test('every fixed place of the app names a key of its table: its name and description, and every description an action, an input, a state entry or a type carries', () => {
  const places: [string, unknown][] = [];
  const walk = (node: unknown, pointer: string): void => {
    if (Array.isArray(node)) node.forEach((x, i) => walk(x, `${pointer}/${i}`));
    else if (node !== null && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (pointer === '' && k === 'localization') continue;
        if (k === 'description' && typeof v === 'string') places.push([`${pointer}/${k}`, v]);
        else walk(v, `${pointer}/${k}`);
      }
    }
  };
  walk(DEFINITION, '');
  places.push(['/meta/name', (DEFINITION['meta'] as Record<string, unknown>)['name']]);
  assert.ok(places.length >= 15, `${places.length} places`);
  for (const [pointer, text] of places) {
    const key = /^=t\('([A-Za-z][A-Za-z0-9_.]*)'\)$/.exec(String(text))?.[1];
    assert.ok(key !== undefined && Object.hasOwn(STRINGS['en']!, key), `${pointer} is a reference to a key: ${String(text)}`);
  }
});

test('as a reader of English: the app in English, left to right, with the times, the date and the figures of en-US', async (t) => {
  const app = await open(t, 'en');
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.deepEqual(shown(page), { language: 'en', direction: 'ltr', name: 'Front desk' });
  assert.deepEqual(page.language, { language: 'en', direction: 'ltr' });
  assert.equal(page.tree().locale, 'en-US');
  assert.deepEqual(page.sections(), ['Sign in', 'Today']);
  assert.equal(page.section, 'Sign in');
  assert.deepEqual(page.titles(), ['Welcome']);
  assert.equal(said(page, 'intro'), 'Please sign in, then collect your badge at the desk.');
  assert.deepEqual([page.get('form').props['label'], page.get('form').props['submitLabel']], ['Visitor sign-in', 'Sign in']);
  assert.deepEqual([page.get('name').props['label'], page.get('visiting').props['label'], page.get('visiting').props['hint'], page.get('reason').props['label']], ['Your name', 'Who are you visiting?', 'The name of the person you have come to see.', 'Reason for your visit']);
  assert.deepEqual(labels(page, 'reason', 'options'), ['Meeting', 'Delivery', 'Interview', 'Maintenance']);
  assert.equal(value(page, 'reason'), 'meeting', 'the stored value is no language’s word');

  await page.chooseSection('today');
  assert.deepEqual(page.titles(), ['Today']);
  assert.deepEqual([page.get('inBuilding').props['label'], page.get('signedIn').props['label'], page.get('thisYear').props['label']], ['In the building', 'Signed in today', 'This year']);
  assert.deepEqual([value(page, 'inBuilding'), value(page, 'signedIn'), value(page, 'thisYear')], [3, 3, 1284]);
  assert.equal(figure('en-US', 1284), '1,284', 'the figure as the painter writes it for en-US');
  assert.equal(said(page, 'present'), '3 visitors are in the building.');
  assert.equal(said(page, 'left'), '0 visitors have signed out.');
  assert.equal(page.get('day').props['title'], 'Visitors on December 2, 2026', 'today’s date, written in full, over the day’s list');
  assert.equal(page.get('visitors').props['label'], 'Visitors on December 2, 2026');
  assert.deepEqual(labels(page, 'visitors', 'columns'), ['Name', 'Visiting', 'Reason', 'Signed in', 'Signed out']);
  assert.deepEqual(rows(page), [
    ['Dana Whitfield', 'Priya Nair', 'Meeting', '9:05 AM', ''],
    ['ليلى حداد', 'Omar Saleh', 'Delivery', '9:40 AM', ''],
    ['佐藤 健', 'Mika Tanaka', 'Interview', '10:15 AM', ''],
  ]);
  assert.equal(page.findAll({ control: 'button', text: 'Sign out' }).length, 3, 'a Sign out button on each row');
  const byReason = page.get('byReason').props;
  assert.deepEqual([byReason['label'], byReason['categoryLabel'], byReason['valueLabel'], labels(page, 'byReason', 'series')], ['Visitors by reason', 'Reason', 'Visitors', ['Visitors']]);
  assert.deepEqual(chart(page), [['Meeting', 1], ['Delivery', 1], ['Interview', 1], ['Maintenance', 0]]);

  // Signing out takes the visitor out of the building and keeps them in the day's count.
  await signOut(page, 'Dana Whitfield');
  assert.deepEqual(rows(page)[0], ['Dana Whitfield', 'Priya Nair', 'Meeting', '9:05 AM', '12:00 PM']);
  assert.deepEqual([value(page, 'inBuilding'), value(page, 'signedIn')], [2, 3]);
  assert.equal(said(page, 'present'), '2 visitors are in the building.');
  assert.equal(said(page, 'left'), '1 visitor has signed out.');
});

test('as a reader of Arabic (Egypt): the app in Arabic, right to left, with the digits, the time and the date of ar-EG', async (t) => {
  const app = await open(t, 'ar');
  const page = app.page;
  assert.deepEqual(shown(page), { language: 'ar', direction: 'rtl', name: 'مكتب الاستقبال' });
  assert.deepEqual(page.language, { language: 'ar', direction: 'rtl' });
  assert.equal(page.tree().locale, 'ar-EG');
  assert.deepEqual(page.sections(), ['تسجيل الدخول', 'اليوم']);
  assert.deepEqual(page.titles(), ['أهلًا وسهلًا']);
  assert.equal(said(page, 'intro'), 'يرجى تسجيل الدخول، ثم استلام بطاقتك من مكتب الاستقبال.');
  assert.deepEqual([page.get('form').props['label'], page.get('form').props['submitLabel']], ['تسجيل دخول زائر', 'تسجيل الدخول']);
  assert.deepEqual([page.get('name').props['label'], page.get('visiting').props['label'], page.get('visiting').props['hint'], page.get('reason').props['label']], ['اسمك', 'من تزور؟', 'اسم الشخص الذي جئت لمقابلته.', 'سبب الزيارة']);
  assert.deepEqual(labels(page, 'reason', 'options'), ['اجتماع', 'توصيل', 'مقابلة عمل', 'صيانة']);

  await page.chooseSection('اليوم');
  assert.deepEqual(page.titles(), ['اليوم']);
  assert.deepEqual([page.get('inBuilding').props['label'], page.get('signedIn').props['label'], page.get('thisYear').props['label']], ['في المبنى', 'زوار اليوم', 'منذ بداية العام']);
  assert.equal(value(page, 'thisYear'), 1284);
  assert.equal(figure('ar-EG', 1284), '١٬٢٨٤', 'the figure as the painter writes it for ar-EG: Arabic digits and separator');
  assert.equal(page.get('day').props['title'], `زوار يوم ${whole('٢ ديسمبر ٢٠٢٦')}`, 'today’s date in full, kept in one piece');
  assert.deepEqual(labels(page, 'visitors', 'columns'), ['الاسم', 'المضيف', 'السبب', 'وقت الدخول', 'وقت الخروج']);
  assert.deepEqual(rows(page), [
    ['Dana Whitfield', 'Priya Nair', 'اجتماع', '٩:٠٥ ص', ''],
    ['ليلى حداد', 'Omar Saleh', 'توصيل', '٩:٤٠ ص', ''],
    ['佐藤 健', 'Mika Tanaka', 'مقابلة عمل', '١٠:١٥ ص', ''],
  ]);
  assert.equal(page.findAll({ control: 'button', text: 'تسجيل الخروج' }).length, 3);
  const byReason = page.get('byReason').props;
  assert.deepEqual([byReason['label'], byReason['categoryLabel'], byReason['valueLabel']], ['الزوار حسب سبب الزيارة', 'السبب', 'الزوار']);
  assert.deepEqual(chart(page), [['اجتماع', 1], ['توصيل', 1], ['مقابلة عمل', 1], ['صيانة', 0]]);
});

test('as a reader of Japanese: the app in Japanese, with the date and the time of ja-JP', async (t) => {
  const app = await open(t, 'ja');
  const page = app.page;
  assert.deepEqual(shown(page), { language: 'ja', direction: 'ltr', name: '受付' });
  assert.deepEqual(page.language, { language: 'ja', direction: 'ltr' });
  assert.equal(page.tree().locale, 'ja-JP');
  assert.deepEqual(page.sections(), ['入館受付', '本日']);
  assert.deepEqual(page.titles(), ['ようこそ']);
  assert.equal(said(page, 'intro'), 'ご記入のうえ、受付で入館証をお受け取りください。');
  assert.deepEqual([page.get('form').props['label'], page.get('form').props['submitLabel']], ['来館者の受付', '受付する']);
  assert.deepEqual([page.get('name').props['label'], page.get('visiting').props['label'], page.get('reason').props['label']], ['お名前', '訪問先の担当者', 'ご用件']);
  assert.deepEqual(labels(page, 'reason', 'options'), ['打ち合わせ', '配達', '面接', 'メンテナンス']);

  await page.chooseSection('本日');
  assert.deepEqual(page.titles(), ['本日']);
  assert.deepEqual([page.get('inBuilding').props['label'], page.get('signedIn').props['label'], page.get('thisYear').props['label']], ['在館中', '本日の受付', '今年の受付']);
  assert.equal(figure('ja-JP', 1284), '1,284');
  assert.equal(said(page, 'present'), '現在、館内の来館者は3名です。');
  assert.equal(said(page, 'left'), '退館済みの来館者は0名です。');
  assert.equal(page.get('day').props['title'], '2026年12月2日の来館者', 'today’s date in the Japanese way');
  assert.deepEqual(labels(page, 'visitors', 'columns'), ['お名前', '訪問先', 'ご用件', '受付時刻', '退館時刻']);
  assert.deepEqual(rows(page), [
    ['Dana Whitfield', 'Priya Nair', '打ち合わせ', '9:05', ''],
    ['ليلى حداد', 'Omar Saleh', '配達', '9:40', ''],
    ['佐藤 健', 'Mika Tanaka', '面接', '10:15', ''],
  ]);
  assert.deepEqual(chart(page), [['打ち合わせ', 1], ['配達', 1], ['面接', 1], ['メンテナンス', 0]]);
});

/** A copy of the app that starts with `count` visitors in the building, for the counts the sample does not reach. */
function withVisitors(t: TestLike, count: number): string {
  const copy = structuredClone(DEFINITION) as unknown as { state: { visitors: { initial: string } } };
  copy.state.visitors.initial = `=range(${count}).map(i, {id: 'v' + string(i), name: 'Visitor ' + string(i + 1), visiting: 'Priya Nair', reason: 'meeting', badge: 101 + i, signedIn: atTime(env.today, '09:00'), signedOut: null})`;
  const path = join(tempFolder(t), 'front-desk.oad.json');
  writeFileSync(path, JSON.stringify(copy));
  return path;
}

test('the Arabic count messages at 0, 1, 2, 3, 11 and 100: no numeral for one and two, the plural after 3, the singular in the accusative after 11 and in the genitive after 100', async (t) => {
  const app = await open(t, 'ar');
  const page = app.page;
  await page.chooseSection('today');
  const present = (): string => said(page, 'present');
  const left = (): string => said(page, 'left');
  assert.deepEqual([present(), left()], [`في المبنى ${whole('٣')} زوار.`, 'لم يسجّل أي زائر خروجه بعد.']);
  await signOut(page, 'Dana Whitfield');
  assert.deepEqual([present(), left()], ['في المبنى زائران.', 'سجّل زائر واحد خروجه.']);
  await signOut(page, 'ليلى حداد');
  assert.deepEqual([present(), left()], ['في المبنى زائر واحد.', 'سجّل زائران خروجهما.']);
  await signOut(page, '佐藤 健');
  assert.deepEqual([present(), left()], ['لا يوجد زوار في المبنى.', `سجّل ${whole('٣')} زوار خروجهم.`]);

  for (const [count, text] of [[11, `في المبنى ${whole('١١')} زائرًا.`], [100, `في المبنى ${whole('١٠٠')} زائر.`]] as const) {
    const many = await open(t, 'ar', { definition: withVisitors(t, count) });
    await many.page.chooseSection('today');
    assert.equal(said(many.page, 'present'), text, `${count} visitors`);
    assert.equal(said(many.page, 'left'), 'لم يسجّل أي زائر خروجه بعد.');
  }
});

test('signing in: the thanks names the visitor as typed, in a sentence of another script, with the next badge number; the form is cleared and the year’s count goes up', async (t) => {
  // An Arabic name in the English sentence.
  const en = (await open(t, 'en')).page;
  await signIn(en, '  سارة المنصوري ', 'Priya Nair', 'delivery');
  assert.deepEqual([en.get('thanks').props['title'], en.get('thanks').props['message']], ['You are signed in', `Thank you, ${whole('سارة المنصوري')}. Your badge number is 104.`]);
  assert.deepEqual([value(en, 'name'), value(en, 'visiting'), value(en, 'reason')], [null, null, 'meeting'], 'the form is ready for the next visitor');
  await en.chooseSection('today');
  assert.deepEqual([value(en, 'inBuilding'), value(en, 'signedIn'), value(en, 'thisYear')], [4, 4, 1285]);
  assert.deepEqual(rows(en)[3], ['سارة المنصوري', 'Priya Nair', 'Delivery', '12:00 PM', '']);

  // A Latin name in the Arabic sentence: the name and the badge number each kept in one piece.
  const ar = (await open(t, 'ar')).page;
  await signIn(ar, 'Tom Becker', 'Mika Tanaka', 'maintenance');
  assert.deepEqual([ar.get('thanks').props['title'], ar.get('thanks').props['message']], ['تم تسجيل دخولك', `شكرًا لك يا ${whole('Tom Becker')}. رقم بطاقتك ${whole('١٠٤')}.`]);
  // A Japanese name in the Japanese sentence needs no marks.
  const ja = (await open(t, 'ja')).page;
  await signIn(ja, '山田 花子', 'Omar Saleh', 'meeting');
  assert.equal(ja.get('thanks').props['message'], '山田 花子様、ありがとうございます。入館証の番号は104番です。');
});

test('a name of spaces alone is not taken: the form is refused, and no visitor or badge number is added', async (t) => {
  const app = await open(t, 'ja');
  const page = app.page;
  assert.deepEqual(await page.input('name', '   '), { ok: true });
  assert.deepEqual(await page.input('visiting', 'Mika Tanaka'), { ok: true });
  assert.equal((await page.submit('form')).ok, false);
  assert.equal(page.find('thanks'), undefined);
  await page.chooseSection('today');
  assert.deepEqual([value(page, 'signedIn'), value(page, 'thisYear')], [3, 1284]);
});

test('a change of language in the middle of a session keeps the visitors, the open section and what is typed; a visitor signed in before it shows their reason in the new language', async (t) => {
  const app = await open(t, 'en');
  const page = app.page;
  await signIn(page, 'Tom Becker', 'Mika Tanaka', 'maintenance');
  await signOut(page, 'Dana Whitfield');
  // Half a sign-in, typed and not sent.
  await page.chooseSection('signIn');
  assert.deepEqual(await page.input('name', 'Grace Okafor'), { ok: true });
  assert.deepEqual(await page.input('reason', 'interview'), { ok: true });

  await page.chooseLanguage('ja');
  assert.equal(page.section, '入館受付', 'the same section, named in Japanese');
  assert.deepEqual(page.titles(), ['ようこそ']);
  assert.deepEqual([value(page, 'name'), value(page, 'reason')], ['Grace Okafor', 'interview'], 'what was typed and chosen is kept');
  assert.equal(page.get('name').props['label'], 'お名前');

  await page.chooseSection('today');
  assert.deepEqual(rows(page), [
    ['Dana Whitfield', 'Priya Nair', '打ち合わせ', '9:05', '12:00'],
    ['ليلى حداد', 'Omar Saleh', '配達', '9:40', ''],
    ['佐藤 健', 'Mika Tanaka', '面接', '10:15', ''],
    ['Tom Becker', 'Mika Tanaka', 'メンテナンス', '12:00', ''],
  ]);
  assert.deepEqual([said(page, 'present'), said(page, 'left')], ['現在、館内の来館者は3名です。', '退館済みの来館者は1名です。']);

  await page.chooseLanguage('ar');
  assert.equal(page.section, 'اليوم', 'the same section, named in Arabic');
  assert.deepEqual(page.language, { language: 'ar', direction: 'rtl' });
  assert.equal(page.tree().locale, 'ar-US', 'Arabic words, the region of the person’s page');
  assert.deepEqual(rows(page).map((r) => r[2]), ['اجتماع', 'توصيل', 'مقابلة عمل', 'صيانة'], 'each reason in Arabic, the one signed in before the change too');
  assert.deepEqual(chart(page), [['اجتماع', 1], ['توصيل', 1], ['مقابلة عمل', 1], ['صيانة', 1]]);
  assert.deepEqual([value(page, 'inBuilding'), value(page, 'signedIn'), value(page, 'thisYear')], [3, 4, 1285]);

  // Following the page's own languages again brings English back.
  await page.chooseLanguage(null);
  assert.equal(page.section, 'Today');
  assert.equal(rows(page)[3]?.[2], 'Maintenance');
});

/**
 * Every text a person reads on the screen, with where it stands: view titles,
 * section labels, and the text props of each node drawn, the labels of its
 * options, columns and series, a chart's records and a table's cells. What
 * is not read (codes, field names, kinds of layout) is left out.
 */
function readable(tree: ResolvedSurface): Map<string, string> {
  const out = new Map<string, string>();
  const NOT_READ = new Set(['field', 'category', 'itemKey', 'kind', 'format', 'variant', 'tone', 'gap', 'id', 'icon', 'items', 'selected', 'sort', 'direction', 'align', 'style', 'emphasis', 'selection', 'orientation']);
  tree.views.forEach((v, i) => out.set(`view ${i} title`, v.title ?? ''));
  (tree.sections ?? []).forEach((s, i) => out.set(`section ${i}`, s.label));
  const walk = (x: unknown, at: string): void => {
    if (typeof x === 'string') out.set(at, x);
    else if (Array.isArray(x)) x.forEach((y, i) => walk(y, `${at}/${i}`));
    else if (x !== null && typeof x === 'object') for (const [k, y] of Object.entries(x)) if (!NOT_READ.has(k) && !(k === 'value' && /options\/\d+$/.test(at))) walk(y, `${at}/${k}`);
  };
  visibleNodes(tree).forEach((n: ViewNode, i) => {
    const at = `node ${i} ${n.control ?? ''}`;
    // A choice's value is the code of the option picked; the person reads the option's label.
    walk(n.control?.endsWith(':choice') === true ? { ...n.props, value: undefined } : n.props, at);
    if (n.control?.endsWith(':chart')) walk(n.props['items'], `${at}/items`);
    (shownRows(n) ?? []).forEach((r, j) => (r.cells ?? []).forEach((c, k) => walk(c.value, `${at}/row ${j}/cell ${k}`)));
  });
  return out;
}

test('no text a person reads is left in one language: the three readers’ screens differ wherever the app speaks, and agree only on what visitors typed', async (t) => {
  const screens: Record<Reader, Map<string, string>[]> = { en: [], ar: [], ja: [] };
  for (const reader of ['en', 'ar', 'ja'] as const) {
    const page = (await open(t, reader)).page;
    await signOut(page, 'Dana Whitfield');
    await signIn(page, 'Tom Becker', 'Mika Tanaka', 'maintenance');
    screens[reader].push(readable(page.tree()));
    await page.chooseSection('today');
    screens[reader].push(readable(page.tree()));
  }
  const typed = new Set([...TYPED, 'Tom Becker']);
  const same: string[] = [];
  screens.en.forEach((en, i) => {
    assert.ok(en.size >= 15, `screen ${i} has ${en.size} texts`);
    for (const [at, text] of en) {
      for (const other of ['ar', 'ja'] as const) {
        const there = screens[other][i]!.get(at);
        assert.notEqual(there, undefined, `${other} screen ${i} has ${at}`);
        if (there === text && /\p{L}/u.test(text) && !typed.has(text)) same.push(`${other} screen ${i} ${at}: ${text}`);
      }
    }
  });
  assert.deepEqual(same, []);
});
