/**
 * An app in English (its default), Arabic and Japanese, for the tests that
 * drive the tools as an agent would. Arabic lacks one text, so its count
 * shows; every text a person reads is in all three.
 */

export const TRIP_STRINGS = {
  en: {
    appName: 'Trip planner',
    appDescription: 'Plans the nights of a trip and what it costs.',
    nightsDescription: 'How many nights the trip lasts.',
    addNightDescription: 'Adds a night to the trip.',
    title: 'Your trip',
    welcome: 'Welcome back, {name}',
    nights: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } },
    budget: 'Budget: {amount}',
    addNight: 'Add a night',
  },
  ar: {
    appName: 'مخطط الرحلات',
    appDescription: 'يخطط ليالي الرحلة وتكلفتها.',
    nightsDescription: 'عدد ليالي الرحلة.',
    title: 'رحلتك',
    welcome: 'مرحبًا بعودتك يا {name}',
    nights: { by: 'count', forms: { one: 'ليلة واحدة', two: 'ليلتان', few: '{count} ليالٍ', many: '{count} ليلة', other: '{count} ليلة' } },
    budget: 'الميزانية: {amount}',
    addNight: 'أضف ليلة',
  },
  ja: {
    appName: '旅行プランナー',
    appDescription: '旅行の泊数と費用を計画します。',
    nightsDescription: '旅行の泊数。',
    addNightDescription: '旅行に1泊追加します。',
    title: 'あなたの旅行',
    welcome: 'おかえりなさい、{name}さん',
    nights: '{count}泊',
    budget: '予算：{amount}',
    addNight: '1泊追加',
  },
};

/** The app, with its texts in `strings`. */
export function tripApp(strings: Record<string, unknown> = TRIP_STRINGS): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.trip',
    version: '1.0.0',
    meta: { name: "=t('appName')", description: "=t('appDescription')" },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    localization: { default: 'en', strings: structuredClone(strings) },
    state: {
      guest: { type: 'string', initial: 'Ana', description: 'The traveler.' },
      nights: { type: 'integer', initial: 3, description: "=t('nightsDescription')" },
      budget: { type: 'number', initial: 1234567.5, description: 'What the trip may cost.' },
    },
    actions: {
      addNight: { description: "=t('addNightDescription')", steps: [{ set: 'state.nights', to: '=state.nights + 1' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: "=t('title')",
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: "=t('welcome', { name: state.guest })" } },
                { control: 'core:text', props: { value: "=t('nights', { count: state.nights })" } },
                { control: 'core:text', props: { value: "=t('budget', { amount: state.budget })" } },
                { control: 'core:button', props: { label: "=t('addNight')" }, on: { press: { run: 'addNight' } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** A whole French table, for the operation that adds a fourth language. */
export const FRENCH = {
  appName: 'Planificateur de voyage',
  appDescription: 'Planifie les nuits d’un voyage et son coût.',
  nightsDescription: 'Le nombre de nuits du voyage.',
  addNightDescription: 'Ajoute une nuit au voyage.',
  title: 'Votre voyage',
  welcome: 'Bon retour, {name}',
  nights: { by: 'count', forms: { one: '{count} nuit', other: '{count} nuits' } },
  budget: 'Budget : {amount}',
  addNight: 'Ajouter une nuit',
  checkout: 'Départ le {day}',
};
