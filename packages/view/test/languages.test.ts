/**
 * What the view tells a painter about language: the surface's `language`,
 * `direction`, `locale` and `languages`, a node's `texts` (the direction of
 * each text whose language is known), a shown view's `titleDirection`, and
 * the `region` of a part shown in another language than the app around it.
 * An app without `localization` tells none of it beyond `language: null`
 * and `direction: 'ltr'`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App, EnvConfig } from '@openappdefinition/runtime';
import { createSession } from '../src/index.ts';
import type { LocalSession, ResolvedSurface, ViewNode } from '../src/index.ts';
import { CORE, alice, def, find, findAll, makeHost, testRegistry, top, viewDef } from './helpers.ts';

const STRINGS = {
  en: {
    appName: 'Trip planner',
    welcome: 'Welcome back, {name}',
    nights: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } },
    pick: 'Pick a city',
    cairo: 'Cairo',
    row: 'A stop',
    second: 'Second page',
    open: 'Open',
    draft: 'Draft',
  },
  ar: { appName: 'مخطط الرحلات', welcome: 'مرحبًا بعودتك يا {name}', pick: 'اختر مدينة', cairo: 'القاهرة', row: 'محطة', second: 'الصفحة الثانية', open: 'افتح', draft: 'مسودة' },
  ja: { appName: '旅行プランナー', welcome: 'おかえりなさい、{name}', pick: '都市を選ぶ', cairo: 'カイロ', row: '立ち寄り先', second: '2ページ目', open: '開く', draft: '下書き' },
};

function tripView(localization: unknown = { default: 'en', strings: STRINGS }) {
  return def({
    ...(localization === null ? {} : { localization }),
    state: {
      guest: { type: 'string', initial: 'Ana' },
      city: { type: 'string?', initial: null },
      stops: { type: 'any', initial: [{ id: 'a' }, { id: 'b' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: "=t('appName')",
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'literal', props: { value: 'Plain words' } },
                { control: 'core:text', id: 'welcome', props: { value: "=t('welcome', {name: state.guest})" } },
                { control: 'core:text', id: 'nights', props: { value: "=t('nights', {count: 3})" } },
                { control: 'core:text', id: 'joined', props: { value: "=t('welcome', {name: state.guest}) + '!'" } },
                { control: 'core:text', id: 'fromState', props: { value: '=state.guest' } },
                {
                  control: 'core:choice',
                  id: 'city',
                  props: { label: "=t('pick')", options: [{ value: 'cai', label: "=t('cairo')" }, { value: 'lis', label: 'Lisbon' }] },
                  bind: { value: 'state.city' },
                },
                { control: 'core:list', id: 'stops', props: { items: '=state.stops', label: 'Stops' }, slots: { item: { control: 'core:text', id: 'stop', props: { value: "=t('row')" } } } },
                { control: 'core:textInput', id: 'draft', props: { label: "=t('draft')" } },
                { control: 'core:link', id: 'go', props: { label: "=t('open')", view: 'second' } },
              ],
            },
          },
          second: { title: "=t('second')", body: { control: 'core:text', props: { value: '=`${state.guest}`' } } },
        },
      },
    },
  });
}

/** The same app with every text call written as plain words and no table: an app without `localization`. */
function plainView(): unknown {
  const plain = (v: unknown): unknown =>
    typeof v === 'string' ? (v.includes('t(') ? 'Plain words' : v) : Array.isArray(v) ? v.map(plain) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
  return plain(tripView(null));
}

async function openWith(definition: unknown, env: Omit<EnvConfig, 'host'>, registry?: unknown[]): Promise<{ app: App; session: LocalSession }> {
  const { host } = makeHost(registry === undefined ? {} : { registry: testRegistry(registry) });
  const r = await host.load(definition, { principal: alice, env });
  if (!r.ok) throw new Error(`load failed: ${r.error.message} ${JSON.stringify(r.diagnostics.filter((d) => d.severity === 'error'))}`);
  await r.app.open('visual');
  await r.app.settled();
  const session = createSession(r.app);
  await session.settled();
  return { app: r.app, session };
}

const node = (s: ResolvedSurface, id: string): ViewNode => find(s, id);

test('the surface says the language, direction and locale of the session, and the languages the app carries', async () => {
  const { session } = await openWith(tripView(), { languages: ['ar-EG'] });
  const s = session.current();
  assert.equal(s.language, 'ar');
  assert.equal(s.direction, 'rtl');
  assert.equal(s.locale, 'ar-EG');
  assert.deepEqual(s.languages, ['en', 'ar', 'ja']);
});

test('a node lists each text whose language is known, with that language\'s direction; a title likewise', async () => {
  const { session } = await openWith(tripView(), { languages: ['ar-EG'] });
  const s = session.current();
  assert.equal(top(s).title, 'مخطط الرحلات');
  assert.equal(top(s).titleDirection, 'rtl');
  assert.deepEqual(node(s, 'literal').texts, { '/value': 'ltr' }, 'a literal is in the default language');
  assert.deepEqual(node(s, 'welcome').texts, { '/value': 'rtl' }, 'exactly one t() call: the language of its table');
  assert.deepEqual(node(s, 'nights').texts, { '/value': 'ltr' }, 'a text that falls back to English is left to right');
  assert.equal(node(s, 'joined').texts, undefined, 'a text joined in an expression has no known language');
  assert.equal(node(s, 'fromState').texts, undefined, 'a value read from state has no known language');
  // An option's label inside the list of options; the bound value is not a text of the definition.
  assert.deepEqual(node(s, 'city').texts, { '/label': 'rtl', '/options/0/label': 'rtl', '/options/1/label': 'ltr' });
  // Every node made from a template is judged by the template, as the definition writes it.
  const stops = findAll(s, (n) => n.id === 'stop');
  assert.equal(stops.length, 2);
  for (const n of stops) assert.deepEqual(n.texts, { '/value': 'rtl' });
  assert.deepEqual(node(s, 'stops').texts, { '/label': 'ltr' });
  // A prop the person may type into is not listed even when the definition gives it a value; its label is.
  assert.deepEqual(node(s, 'draft').texts, { '/label': 'rtl' });
});

test('a change of language while the app runs: the texts change in place, the place in the app and typed text are kept', async () => {
  const { app, session } = await openWith(tripView(), { languages: ['ar-EG'] });
  assert.equal((await session.input(node(session.current(), 'draft').key, 'value', 'my notes')).ok, true);
  assert.equal((await session.navigate('second')).ok, true);
  await session.settled();
  assert.equal(top(session.current()).view, 'second');
  assert.equal(top(session.current()).titleDirection, 'rtl');

  app.setEnvironment({ languages: ['ja-JP'] });
  await app.settled();
  await session.settled();
  let s = session.current();
  assert.deepEqual([s.language, s.direction, s.locale, s.depth], ['ja', 'ltr', 'ja-JP', 2]);
  assert.equal(top(s).view, 'second', 'the place in the app is kept');
  assert.equal(top(s).title, '2ページ目');
  assert.equal(top(s).titleDirection, 'ltr');

  assert.equal((await session.back()).ok, true);
  await session.settled();
  s = session.current();
  assert.equal(node(s, 'draft').props['value'], 'my notes', 'what the person typed is kept');
  assert.equal(node(s, 'welcome').props['value'], 'おかえりなさい、Ana');
  assert.deepEqual(node(s, 'welcome').texts, { '/value': 'ltr' });

  // A kept choice over the same person: English, with the locale English in Japan is written in.
  app.setEnvironment({ language: 'en' });
  await app.settled();
  await session.settled();
  s = session.current();
  assert.deepEqual([s.language, s.direction, s.locale], ['en', 'ltr', 'en-JP']);
  assert.equal(node(s, 'welcome').props['value'], 'Welcome back, Ana');
});

test('an app that carries one language says it without a list of languages', async () => {
  const { session } = await openWith(tripView({ default: 'ar', strings: { ar: { ...STRINGS.en, ...STRINGS.ar } } }), { languages: ['en-US'] });
  const s = session.current();
  assert.deepEqual([s.language, s.direction, s.locale, s.languages], ['ar', 'rtl', 'ar-US', undefined]);
  assert.deepEqual(node(s, 'literal').texts, { '/value': 'rtl' }, 'a literal is in the declared default language');
});

test('an app without localization: language null, direction ltr, no locale, no languages, and no texts, title direction or region anywhere', async () => {
  const { session } = await openWith(plainView(), { languages: ['ar-EG'], locale: 'ar-EG' });
  const s = session.current();
  assert.equal(s.language, null);
  assert.equal(s.direction, 'ltr');
  assert.equal('locale' in s, false);
  assert.equal('languages' in s, false);
  assert.equal('titleDirection' in top(s), false);
  assert.deepEqual(findAll(s, (n) => 'texts' in n || 'region' in n), []);
});

const greeter = {
  oad: '0.2',
  id: 'com.example.greeter',
  version: '1.0.0',
  meta: { name: 'Greeter', description: 'Greets.' },
  uses: { catalogs: { core: CORE } },
  localization: { default: 'ja', strings: { ja: { hi: 'こんにちは' }, en: { hi: 'Hello' } } },
  state: { n: { type: 'integer', initial: 1250 } },
  exports: { views: ['hello'], state: ['n'] },
  surfaces: { visual: { start: 'hello', views: { hello: { body: { control: 'core:stack', children: [{ control: 'core:text', id: 'hi', props: { value: "=t('hi')" } }] } } } } },
};

const plainPart = {
  oad: '0.2',
  id: 'com.example.plain',
  version: '1.0.0',
  meta: { name: 'Plain', description: 'Plain.' },
  uses: { catalogs: { core: CORE } },
  exports: { views: ['hello'] },
  surfaces: { visual: { start: 'hello', views: { hello: { body: { control: 'core:text', id: 'plainHi', props: { value: 'Hi' } } } } } },
};

function withParts() {
  return viewDef(
    { control: 'core:stack', children: [{ control: 'core:text', id: 'own', props: { value: "=t('welcome', {name: 'Ana'})" } }, { part: 'g', view: 'hello', id: 'greeter' }, { part: 'p', view: 'hello', id: 'plain' }] },
    {
      uses: { catalogs: { core: CORE }, definitions: { greeter: { id: 'com.example.greeter', version: '^1.0.0' }, plain: { id: 'com.example.plain', version: '^1.0.0' } } },
      parts: { g: { definition: 'greeter' }, p: { definition: 'plain' } },
      localization: { default: 'en', strings: { en: STRINGS.en, ar: STRINGS.ar } },
    },
  );
}

test('a part is shown in its own language, from its own table, and its region says so where it differs from the app around it', async () => {
  const { app, session } = await openWith(withParts(), { languages: ['ar-EG', 'ja-JP'] }, [greeter, plainPart]);
  const s = session.current();
  assert.equal(s.language, 'ar');
  // The part carries Japanese and English: the person's first language it has is Japanese.
  assert.deepEqual(app.parts['g']!.language(), { language: 'ja', direction: 'ltr', locale: 'ja-JP' });
  assert.equal(app.parts['g']!.evaluate('=env.language'), 'ja');
  assert.equal(app.parts['g']!.evaluate('=formatNumber(state.n)'), new Intl.NumberFormat('ja-JP').format(1250));
  assert.equal(app.evaluate('=formatNumber(1250)'), new Intl.NumberFormat('ar-EG').format(1250));
  const region = node(s, 'greeter');
  assert.deepEqual(region.region, { language: 'ja', direction: 'ltr' });
  assert.equal(node(s, 'g.hi').props['value'], 'こんにちは');
  assert.deepEqual(node(s, 'g.hi').texts, { '/value': 'ltr' });
  // A part without localization inside an app with it: no language of its own, left to right, the host's locale.
  assert.deepEqual(node(s, 'plain').region, { language: null, direction: 'ltr' });
  assert.equal(node(s, 'plain').texts, undefined);
  assert.deepEqual(app.parts['p']!.language(), { language: null, direction: 'ltr', locale: 'en-US' });
  assert.equal(node(s, 'own').region, undefined);

  // The kept choice of the app is applied to the part's own tags: English is one of them.
  app.setEnvironment({ language: 'en' });
  await app.settled();
  await session.settled();
  const after = session.current();
  assert.equal(after.language, 'en');
  assert.equal(node(after, 'g.hi').props['value'], 'Hello');
  assert.equal(node(after, 'greeter').region, undefined, 'the part now shows the language of the app around it');
});
