/**
 * A small app that carries its texts in English (its default), Arabic and
 * Japanese, for the tests of how a person's languages reach a session: a
 * welcome with a blank, a count with plural forms, a figure the painter
 * writes beside the same figure the app writes, a table with a date and a
 * number, its name, description and a permission's reason written as
 * references, and one text only English has. Without `localization` (see
 * `languagesApp(false)`) it is the same app in English alone. The host's
 * tests use it too.
 *
 * With `figures`, it opens on a view of every other figure the painter
 * writes itself: a chart's axis and values, a slider's output, a progress
 * amount, an amount with its currency symbol beside an input. With `part`,
 * that view also shows a part in its own language (`languagesPart`, in
 * Japanese and English, and `plainPart`, which declares no language).
 */
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

export const LANGUAGES_STRINGS = {
  en: {
    appName: 'Trip planner',
    appAbout: 'Plans the trips you take.',
    welcome: 'Welcome back, {name}',
    nights: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } },
    saved: 'Saved so far',
    reason: 'Tells you when a trip is near.',
    onlyEnglish: 'Packing list',
    open: 'Open the trip',
    trip: 'The trip',
    note: 'Note',
    addNight: 'Adds one night to the trip.',
    agentHelp: 'Use addNight to make the trip longer.',
  },
  ar: {
    appName: 'مخطط الرحلات',
    appAbout: 'يخطط الرحلات التي تقوم بها.',
    welcome: 'مرحبًا بعودتك يا {name}',
    nights: { by: 'count', forms: { zero: 'لا ليالٍ', one: 'ليلة واحدة', two: 'ليلتان', few: '{count} ليالٍ', many: '{count} ليلة', other: '{count} ليلة' } },
    saved: 'المدخر حتى الآن',
    open: 'افتح الرحلة',
    trip: 'الرحلة',
    note: 'ملاحظة',
    reason: 'يخبرك عندما تقترب رحلة.',
    addNight: 'يضيف ليلة واحدة إلى الرحلة.',
    agentHelp: 'استخدم addNight لإطالة الرحلة.',
  },
  ja: {
    appName: '旅行プランナー',
    appAbout: 'あなたの旅行を計画します。',
    welcome: 'おかえりなさい、{name}さん',
    nights: '{count}泊',
    saved: 'これまでの貯金',
    open: '旅行を開く',
    trip: '旅行',
    note: 'メモ',
    reason: '旅行が近づくとお知らせします。',
    addNight: '旅行に1泊追加します。',
  },
};

/** The figure the app shows twice: once written by the painter, once by an expression. */
export const FIGURE = 1234567;

function texts(localized: boolean): { t: (key: keyof typeof LANGUAGES_STRINGS.en, values?: string) => string; fixed: (key: keyof typeof LANGUAGES_STRINGS.en) => string } {
  const en = LANGUAGES_STRINGS.en as Record<string, unknown>;
  return {
    t: (key, values) => (localized ? `=t('${key}'${values === undefined ? '' : `, ${values}`})` : key === 'welcome' ? "='Welcome back, ' + state.traveler" : key === 'nights' ? "=string(state.nights) + ' nights'" : String(en[key])),
    fixed: (key) => (localized ? `=t('${key}')` : String(en[key])),
  };
}

/** A part that carries its texts in Japanese (its default) and English. */
export function languagesPart(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.greeter',
    version: '1.0.0',
    meta: { name: 'Greeter', description: 'Greets.' },
    uses: { catalogs: { core: CORE } },
    localization: { default: 'ja', strings: { ja: { hi: 'こんにちは' }, en: { hi: 'Hello' } } },
    exports: { views: ['hello'] },
    surfaces: { visual: { start: 'hello', views: { hello: { body: { control: 'core:stack', children: [{ control: 'core:text', id: 'hi', props: { value: "=t('hi')" } }] } } } } },
  };
}

/** A part that declares no language. */
export function plainPart(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.plain',
    version: '1.0.0',
    meta: { name: 'Plain', description: 'Plain.' },
    uses: { catalogs: { core: CORE } },
    exports: { views: ['hello'] },
    surfaces: { visual: { start: 'hello', views: { hello: { body: { control: 'core:text', id: 'plainHi', props: { value: 'Hi' } } } } } },
  };
}

/** The second figure of the chart. */
export const SECOND = 2345678;

function figuresView(localized: boolean, part: boolean): Record<string, unknown> {
  const { t, fixed } = texts(localized);
  return {
    title: fixed('saved'),
    body: {
      control: 'core:stack',
      children: [
        {
          control: 'core:chart',
          id: 'chart',
          props: { kind: 'bar', label: t('saved'), items: `=[{day: '2026-12-01', amount: ${FIGURE}}, {day: '2026-12-02', amount: ${SECOND}}]`, category: 'day', series: [{ field: 'amount', label: 'Amount' }] },
        },
        { control: 'core:slider', id: 'level', props: { label: t('saved'), min: 0, max: 2000000, step: 1000, value: 1234000 } },
        { control: 'core:progress', id: 'progress', props: { label: t('saved'), value: FIGURE, max: 2000000, format: 'currency', currency: 'EUR' } },
        { control: 'core:numberInput', id: 'budget', props: { label: t('saved'), value: 1234.5, format: 'currency', currency: 'EUR' } },
        ...(part ? [{ part: 'g', view: 'hello', id: 'greeter' }, { part: 'p', view: 'hello', id: 'plain' }] : []),
      ],
    },
  };
}

export function languagesApp(localized = true, options: { figures?: boolean; part?: boolean } = {}): Record<string, unknown> {
  const { t, fixed } = texts(localized);
  const figures = options.figures === true || options.part === true;
  const part = options.part === true;
  return {
    oad: '0.2',
    id: 'com.example.languages',
    version: '1.0.0',
    meta: { name: fixed('appName'), description: fixed('appAbout'), icon: 'calendar' },
    ...(localized ? { localization: { default: 'en', strings: LANGUAGES_STRINGS } } : {}),
    uses: { catalogs: { core: CORE }, ...(part ? { definitions: { greeter: { id: 'com.example.greeter', version: '^1.0.0' }, plain: { id: 'com.example.plain', version: '^1.0.0' } } } : {}) },
    ...(part ? { parts: { g: { definition: 'greeter' }, p: { definition: 'plain' } } } : {}),
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you about your trips.', required: true } },
    grants: {
      // Notifying other people reaches beyond the app, so the host asks for this.
      tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: fixed('reason'), required: true },
    },
    actions: {
      addNight: { description: fixed('addNight'), steps: [{ set: 'state.nights', to: '=state.nights + 1' }] },
    },
    state: {
      traveler: { type: 'string', initial: 'Ana', description: 'The first name of the traveler.' },
      nights: { type: 'integer', initial: 3, description: 'How many nights the trip lasts.' },
      note: { type: 'string', initial: '', description: 'A note about the trip.' },
      greeting: { type: 'string', derive: localized ? "t('welcome', { name: state.traveler })" : "'Welcome back, ' + state.traveler", description: 'The welcome, as the reader of this session reads it.' },
    },
    surfaces: {
      visual: {
        start: figures ? 'figures' : 'home',
        views: {
          ...(figures ? { figures: figuresView(localized, part) } : {}),
          home: {
            title: fixed('appName'),
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'welcome', props: { value: t('welcome', '{ name: state.traveler }') } },
                { control: 'core:text', id: 'nights', props: { value: t('nights', '{ count: state.nights }') } },
                { control: 'core:stat', id: 'saved', props: { label: t('saved'), value: FIGURE } },
                { control: 'core:text', id: 'figure', props: { value: `=formatNumber(${FIGURE})` } },
                { control: 'core:text', id: 'day', props: { value: "=formatDate('2026-12-02', 'long')" } },
                { control: 'core:text', id: 'only', props: { value: t('onlyEnglish') } },
                { control: 'core:text', id: 'said', props: { value: '=`language ${env.language} direction ${env.direction} locale ${env.locale} end`' } },
                {
                  control: 'core:table',
                  id: 'table',
                  props: {
                    label: t('trip'),
                    items: `=[{day: '2026-12-02', amount: ${FIGURE}}]`,
                    columns: [
                      { field: 'day', label: 'Day', format: 'date' },
                      { field: 'amount', label: 'Amount', format: 'number' },
                    ],
                  },
                },
                { control: 'core:button', id: 'open', props: { label: t('open') }, on: { press: { navigate: 'trip' } } },
              ],
            },
          },
          trip: {
            title: fixed('trip'),
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:textInput', id: 'note', props: { label: t('note') }, bind: { value: 'state.note' } },
                { control: 'core:text', id: 'tripNights', props: { value: t('nights', '{ count: state.nights }') } },
              ],
            },
          },
        },
      },
      agent: { instructions: fixed('agentHelp') },
    },
  };
}
