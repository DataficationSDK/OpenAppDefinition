/**
 * The language a session shows: `env.language`, `env.direction` and
 * `env.locale` from the person's languages and the kept choice, the texts
 * `t()` answers in that language (and the English text, written for
 * English, where a table lacks a key), a change of language while the app
 * runs, the fixed-text places for whoever reads them, and an app without
 * `localization`, which shows no language at all.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApprovalRequest, ConfirmPrompt } from '../src/index.ts';
import { FakeProvider, alice, approver, def, here, loadOk, makeHost } from './helpers.ts';

const bank = (): FakeProvider => new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [], transfer: () => 'done' });

const FSI = '\u2068';
const PDI = '\u2069';

/** English (the default), Arabic and Japanese; `nights` only English has. */
const LOCALIZATION = {
  default: 'en',
  strings: {
    en: {
      appName: 'Trip planner',
      about: 'Plans trips with friends.',
      welcome: 'Welcome back, {name}',
      items: { by: 'count', forms: { one: '{count} item', other: '{count} items' } },
      nights: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } },
      why: 'Reads your calendar to find free days.',
      bookAbout: 'Books the trip.',
    },
    ar: {
      appName: 'مخطط الرحلات',
      about: 'يخطط الرحلات مع الأصدقاء.',
      welcome: 'مرحبًا بعودتك يا {name}',
      items: { by: 'count', forms: { zero: 'لا عناصر', one: 'عنصر واحد', two: 'عنصران', few: '{count} عناصر', many: '{count} عنصرًا', other: '{count} عنصر' } },
      why: 'يقرأ تقويمك ليجد الأيام الحرة.',
      bookAbout: 'يحجز الرحلة.',
    },
    ja: {
      appName: '旅行プランナー',
      welcome: 'おかえりなさい、{name}',
      items: { by: 'count', forms: { other: '{count}個' } },
      bookAbout: '旅行を予約します。',
    },
  },
};

/** The app: derived texts that read `t()` or a format, and some that read neither. */
function tripApp(extra: Record<string, unknown> = {}) {
  return def({
    meta: { name: "=t('appName')", description: "=t('about')" },
    localization: LOCALIZATION,
    state: {
      guest: { type: 'string', initial: 'Ana' },
      count: { type: 'integer', initial: 3 },
      big: { type: 'integer', initial: 1250 },
      greeting: { type: 'string', derive: "t('welcome', {name: state.guest})" },
      itemsText: { type: 'string', derive: "t('items', {count: state.count})" },
      stay: { type: 'string', derive: "t('nights', {count: state.big})" },
      price: { type: 'string', derive: 'formatNumber(state.big)' },
      doubled: { type: 'integer', derive: 'state.count * 2' },
      boxed: { type: 'any', derive: '[{n: state.count}]' },
      said: { type: 'string', initial: '' },
    },
    actions: {
      rename: { description: "=t('bookAbout')", input: { name: { type: 'string', description: 'n' } }, steps: [{ set: 'state.guest', to: '=input.name' }] },
      remember: { description: 'Remembers the greeting.', steps: [{ set: 'state.said', to: "=t('welcome', {name: state.guest})" }] },
    },
    ...extra,
  });
}

const ctx = { surface: null } as const;
const fmt = (locale: string, n: number): string => new Intl.NumberFormat(locale).format(n);

test('a person whose languages are ["ar-EG"] is shown Arabic, right to left, numbers written for Egypt; a key Arabic lacks is English, written for English', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, tripApp(), alice, undefined, { env: { languages: ['ar-EG'] } });
  const env = app.snapshot().env;
  assert.equal(env['language'], 'ar');
  assert.equal(env['direction'], 'rtl');
  assert.equal(env['locale'], 'ar-EG');
  const s = app.snapshot().state;
  // In a right-to-left text every inserted value is kept in one piece.
  assert.equal(s['greeting'], `مرحبًا بعودتك يا ${FSI}Ana${PDI}`);
  assert.equal(s['itemsText'], `${FSI}${fmt('ar-EG', 3)}${PDI} عناصر`, 'the Arabic plural rule chooses few for 3');
  // `nights` has no Arabic entry: the English one, its number written as English in Egypt writes it, by the English plural rule.
  assert.equal(s['stay'], `${fmt('en-EG', 1250)} nights`);
  assert.equal(s['price'], fmt('ar-EG', 1250), 'formatNumber writes for env.locale, the same as the words beside it');
  assert.deepEqual(app.language(), { language: 'ar', direction: 'rtl', locale: 'ar-EG' });
});

test('a change of the person\'s languages while the app runs: the same session, its state kept, the texts and formats worked out again and nothing else', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, tripApp(), alice, undefined, { env: { languages: ['ar-EG'] } });
  assert.ok((await app.invoke('rename', { name: 'Dana' }, ctx)).ok);
  const boxed = app.snapshot().state['boxed'];
  const heard: string[][] = [];
  app.subscribe((c) => heard.push(c.changed));

  app.setEnvironment({ languages: ['ja-JP'] });
  await app.settled();
  const env = app.snapshot().env;
  assert.deepEqual([env['language'], env['direction'], env['locale']], ['ja', 'ltr', 'ja-JP']);
  const s = app.snapshot().state;
  assert.equal(s['guest'], 'Dana', 'state the person changed is kept');
  assert.equal(s['greeting'], 'おかえりなさい、Dana');
  assert.equal(s['itemsText'], '3個');
  assert.equal(s['stay'], `${fmt('en-JP', 1250)} nights`, 'still English: neither Japanese nor Arabic has nights');
  assert.equal(s['price'], fmt('ja-JP', 1250));
  assert.equal(s['boxed'], boxed, 'a derived entry that reads neither a text nor env is not worked out again');
  assert.equal(heard.length, 1);
  const changedState = heard[0]!.filter((k) => k.startsWith('state.')).sort();
  assert.deepEqual(changedState, ['state.greeting', 'state.itemsText', 'state.price'], 'only what reads a text or a format changed; stay reads the same English words, and doubled and boxed read no env');
  assert.deepEqual(heard[0]!.filter((k) => k.startsWith('env.')).sort(), ['env.direction', 'env.language', 'env.locale']);

  // The person keeps English for this app: English over the same person, numbers written as English in Japan.
  app.setEnvironment({ language: 'en' });
  await app.settled();
  const en = app.snapshot().env;
  assert.deepEqual([en['language'], en['direction'], en['locale']], ['en', 'ltr', 'en-JP']);
  assert.equal(app.snapshot().state['greeting'], 'Welcome back, Dana');
  assert.equal(app.snapshot().state['itemsText'], '3 items');

  // Clearing the kept choice shows the person's language again.
  app.setEnvironment({ language: null });
  await app.settled();
  assert.equal(app.snapshot().env['language'], 'ja');
});

test('a change of the person\'s languages counts language and locale as changed even when their values stay the same', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, tripApp(), alice, undefined, { env: { languages: ['ar-EG'] } });
  const heard: string[][] = [];
  app.subscribe((c) => heard.push(c.changed));
  // Still Arabic in Egypt, but the person's second language now decides where an English text is written.
  app.setEnvironment({ languages: ['ar-EG', 'en-GB'] });
  await app.settled();
  assert.deepEqual([app.snapshot().env['language'], app.snapshot().env['locale']], ['ar', 'ar-EG']);
  assert.equal(heard.length, 1);
  assert.deepEqual(heard[0]!.filter((k) => k.startsWith('env.')).sort(), ['env.language', 'env.locale']);
  assert.equal(app.snapshot().state['stay'], `${fmt('en-GB', 1250)} nights`, 'the English text is now written as English in Britain');
});

test('a text stored by a step stays in the language of the moment it was stored', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, tripApp(), alice, undefined, { env: { languages: ['ja-JP'] } });
  assert.ok((await app.invoke('remember', {}, ctx)).ok);
  assert.equal(app.snapshot().state['said'], 'おかえりなさい、Ana');
  app.setEnvironment({ languages: ['en-US'] });
  await app.settled();
  assert.equal(app.snapshot().state['said'], 'おかえりなさい、Ana');
  assert.equal(app.evaluate("=t('welcome', {name: 'Ana'})"), 'Welcome back, Ana');
});

test('without languages the person\'s languages are [locale]; a change of that locale changes the language too', async () => {
  const { host } = makeHost({ env: { locale: 'ar-EG' } });
  const app = await loadOk(host, tripApp());
  assert.deepEqual([app.snapshot().env['language'], app.snapshot().env['locale']], ['ar', 'ar-EG']);
  app.setEnvironment({ locale: 'ja-JP' });
  await app.settled();
  assert.deepEqual([app.snapshot().env['language'], app.snapshot().env['direction'], app.snapshot().env['locale']], ['ja', 'ltr', 'ja-JP']);
});

test('a kept choice that is not one of the app\'s tags is ignored; one that is wins over the person', async () => {
  const { host } = makeHost();
  const ignored = await loadOk(host, tripApp(), alice, 'one', { env: { languages: ['ja-JP'], language: 'fr' } });
  assert.equal(ignored.snapshot().env['language'], 'ja');
  const kept = await loadOk(host, tripApp(), alice, 'two', { env: { languages: ['ja-JP'], language: 'ar' } });
  assert.deepEqual([kept.snapshot().env['language'], kept.snapshot().env['direction'], kept.snapshot().env['locale']], ['ar', 'rtl', 'ar-JP']);
});

test('an app that declares its language and carries no table: that language and its direction, and t() finds no key', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, def({ localization: { default: 'ar' } }), alice, undefined, { env: { languages: ['en-US'] } });
  assert.deepEqual([app.snapshot().env['language'], app.snapshot().env['direction'], app.snapshot().env['locale']], ['ar', 'rtl', 'ar-US']);
  const r = app.tryEvaluate("=t('anything')");
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error.message : '', /missing/);
});

test('an app without localization: language null, direction ltr, the locale as the host gives it, and t() is not available', async () => {
  const { host } = makeHost({ env: { locale: 'fr-FR' } });
  const app = await loadOk(host, def({ state: { n: { type: 'number', initial: 1 } } }), alice, undefined, { env: { languages: ['ar-EG'] } });
  const env = app.snapshot().env;
  assert.deepEqual([env['language'], env['direction'], env['locale']], [null, 'ltr', 'fr-FR']);
  assert.deepEqual(Object.getOwnPropertySymbols(env), [], 'its environment carries nothing beyond its fields');
  assert.deepEqual(app.language(), { language: null, direction: 'ltr', locale: 'fr-FR' });
  assert.equal(app.textDirection('Hello'), null);
  const r = app.tryEvaluate("=t('x')");
  assert.match(!r.ok ? r.error.message : '', /effect|not available/);
  // A change of the person's languages changes nothing an app without localization shows.
  const heard: string[][] = [];
  app.subscribe((c) => heard.push(c.changed));
  app.setEnvironment({ languages: ['ja-JP'] });
  await app.settled();
  assert.deepEqual(heard, []);
  assert.equal(app.snapshot().env['locale'], 'fr-FR');
});

/** The rows of a file of `conformance/0.2/languages/`. */
function rows(file: string): Record<string, unknown>[] {
  return JSON.parse(readFileSync(join(here, '../../../conformance/0.2/languages', file), 'utf8')) as Record<string, unknown>[];
}

/** An app with these tags (each with a table) and this default. */
function tagged(languages: string[], dflt: string) {
  return def({ localization: { default: dflt, strings: Object.fromEntries([...new Set([...languages, dflt])].map((l) => [l, {}])) } });
}

test('a session shows the language each row of choosing.json chooses', async () => {
  const { host } = makeHost();
  let i = 0;
  for (const row of rows('choosing.json')) {
    const env: Record<string, unknown> = { languages: row['person'] };
    if (row['choice'] !== undefined) env['language'] = row['choice'];
    const app = await loadOk(host, tagged(row['languages'] as string[], row['default'] as string), alice, `c${i++}`, { env });
    assert.equal(app.snapshot().env['language'], row['expect'], String(row['note']));
  }
});

test('a session writes numbers in the locale each row of formatting-locale.json gives, and shows the direction of direction.json', async () => {
  const { host } = makeHost();
  let i = 0;
  for (const row of rows('formatting-locale.json')) {
    const language = row['language'] as string;
    const app = await loadOk(host, def({ localization: { default: language } }), alice, `l${i++}`, { env: { languages: row['person'] as string[] } });
    assert.equal(app.snapshot().env['locale'], row['expect'], String(row['note']));
  }
  for (const row of rows('direction.json')) {
    const language = row['language'] as string;
    const app = await loadOk(host, def({ localization: { default: language } }), alice, `d${i++}`, { env: { languages: ['en-US'] } });
    assert.equal(app.snapshot().env['language'], language);
    assert.equal(app.snapshot().env['direction'], row['expect'], String(row['note']));
  }
});

test('the direction of a text as the definition writes it: a literal is the default language, exactly one t() call the table it comes from, anything else unknown', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, tripApp(), alice, undefined, { env: { languages: ['ar-EG'] } });
  assert.equal(app.textDirection('Plain words'), 'ltr', 'a literal is in the default language, English');
  assert.equal(app.textDirection('==starts with ='), 'ltr');
  assert.equal(app.textDirection("=t('welcome', {name: state.guest})"), 'rtl');
  assert.equal(app.textDirection("=t('nights', {count: 2})"), 'ltr', 'a text that falls back to English is left to right');
  assert.equal(app.textDirection("=t('welcome', {name: 'x'}) + '!'"), null, 'a text joined in an expression');
  assert.equal(app.textDirection('=state.guest'), null, 'a value read from state');
  assert.equal(app.textDirection("=t('noSuchKey')"), null);
  assert.equal(app.textDirection(3), null);
});

test('fixed-text places: the person reads them in the language they are shown; the app\'s own principal is named in the default language', async () => {
  const seen: ApprovalRequest[][] = [];
  const metas: unknown[] = [];
  const base = approver({}, seen);
  const { host } = makeHost({
    providers: [bank()],
    approver: {
      decide(requests, context) {
        metas.push(context?.meta);
        return base.decide(requests, context);
      },
    },
  });
  const extra = {
    capabilities: { bank: { contract: 't:bank', description: 'Bank.', config: { accountKind: 'checking' } } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: "=t('why')" } },
    rules: { stamp: { description: 'Stamps.', when: { becomes: 'state.count > 3' }, do: [{ set: 'state.said', to: '=user.name' }] } },
    actions: {
      rename: { description: "=t('bookAbout')", confirm: true, input: { name: { type: 'string', description: 'n' } }, steps: [{ set: 'state.guest', to: '=input.name' }] },
      more: { description: 'More.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
    },
  };
  const app = await loadOk(host, tripApp(extra), alice, undefined, { env: { languages: ['ar-EG'] } });
  // The permission sheet: the reason and the app's name in Arabic, with the language they are written in.
  const asked = seen.flat().find((r) => r.name === 'read')!;
  assert.equal(asked.reason, 'يقرأ تقويمك ليجد الأيام الحرة.');
  assert.equal(asked.language, 'ar');
  assert.deepEqual(metas[0], { name: 'مخطط الرحلات', description: 'يخطط الرحلات مع الأصدقاء.', nameLanguage: 'ar', descriptionLanguage: 'ar' });
  // A confirmation: the action's description in Arabic.
  const prompts: ConfirmPrompt[] = [];
  const r = await app.invoke('rename', { name: 'Dana' }, { ...ctx, confirm: async (p) => (prompts.push(p), true) });
  assert.ok(r.ok);
  assert.equal(prompts[0]!.description, 'يحجز الرحلة.');
  assert.equal(prompts[0]!.language, 'ar', 'the confirmation says the language its description is written in');
  // Nobody in a session reads the app principal's name: it is the default language's, the same on every machine.
  assert.ok((await app.invoke('more', {}, ctx)).ok);
  await app.settled();
  assert.equal(app.snapshot().state['said'], 'Trip planner');
  // What the handle gives a reader of its own fixed texts.
  assert.equal(app.fixedText("=t('appName')"), 'مخطط الرحلات');
  assert.equal(app.fixedText('Plain'), 'Plain');
  assert.equal(app.fixedText("=t('nope')"), "=t('nope')", 'a reference no table has comes back as written');
});

test('a reason that falls back to the default language says it is written in the default language', async () => {
  const seen: ApprovalRequest[][] = [];
  const metas: unknown[] = [];
  const base = approver({}, seen);
  const { host } = makeHost({
    providers: [bank()],
    approver: {
      decide(requests, context) {
        metas.push(context?.meta);
        return base.decide(requests, context);
      },
    },
  });
  const extra = {
    capabilities: { bank: { contract: 't:bank', description: 'Bank.', config: { accountKind: 'checking' } } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: "=t('why')" }, plain: { capability: 'bank', scopes: ['transactions.write'], reason: 'Moves money.' } },
  };
  await loadOk(host, tripApp(extra), alice, undefined, { env: { languages: ['ja-JP'] } });
  const read = seen.flat().find((r) => r.name === 'read')!;
  assert.equal(read.reason, 'Reads your calendar to find free days.');
  assert.equal(read.language, 'en');
  const plain = seen.flat().find((r) => r.name === 'plain')!;
  assert.equal(plain.reason, 'Moves money.');
  assert.equal(plain.language, 'en', 'a plain reason is in the default language');
  // The name has a Japanese text and the description has none: each says the language it is written in.
  assert.deepEqual(metas[0], { name: '旅行プランナー', description: 'Plans trips with friends.', nameLanguage: 'ja', descriptionLanguage: 'en' });
});

test('an app without localization asks with its reason and meta exactly as written', async () => {
  const seen: ApprovalRequest[][] = [];
  const metas: unknown[] = [];
  const base = approver({}, seen);
  const { host } = makeHost({
    providers: [bank()],
    approver: {
      decide(requests, context) {
        metas.push(context?.meta);
        return base.decide(requests, context);
      },
    },
  });
  const d = def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.', config: { accountKind: 'checking' } } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Reads your bank.' } },
  });
  await loadOk(host, d, alice, undefined, { env: { languages: ['ar-EG'] } });
  const read = seen.flat().find((r) => r.name === 'read')!;
  assert.equal(read.reason, 'Reads your bank.');
  assert.equal('language' in read, false);
  assert.deepEqual(metas[0], { name: 'Test', description: 'A test app.' }, 'and the meta says no language');
});
