/**
 * The samples the playground lists: their order, the one line it says about
 * each (which of the format's abilities the app shows), and the people of a
 * sample that is about more than one person. The build adds each sample's
 * name and icon from its definition and fails when an example of the
 * repository with a visual surface is missing here.
 */

/** One person the playground opens an app for. */
export interface SamplePerson {
  id: string;
  name: string;
}

/** What the playground says about a sample, beside what its definition says. */
export interface SampleWords {
  /** One line on what the app shows of the format. */
  line: string;
  /**
   * Two people for a sample that is about more than one: the first opens
   * the app and owns its instance, the second is admitted beside them.
   */
  people?: readonly [SamplePerson, SamplePerson];
  /** What the second person beside the first shows, said on the control that opens it. */
  together?: string;
}

/** A sample as the page lists it. */
export interface SampleEntry extends SampleWords {
  /** The example's folder name, as `?example=` names it. */
  name: string;
  /** The app's name, from its definition. */
  title: string;
  /** The app's icon name, from its definition, or null. */
  icon: string | null;
}

/**
 * The order of the list: the samples that tell most about the format first,
 * with apps for work and apps drawn on a canvas side by side from the first
 * row of three on. The first is the one the playground opens when the
 * address names none.
 */
export const SAMPLE_ORDER: readonly string[] = [
  'component-gallery',
  'stackfall',
  'table-for-two',
  'front-desk',
  'purchase-approval',
  'orrery',
  'support-dashboard',
  'five-in-a-row',
  'trip-planner',
  'rosette',
  'word-game',
  'grid-sketch',
  'slide',
  'site-inspection',
  'expense-agent',
  'trip-savings',
  'book-club',
  'goal',
  'support-dashboard-premium',
];

/** The locale of every listed sample and of the gallery's demonstrations: the samples' words are American English, so their values are formatted to match. */
export const SAMPLE_LOCALE = 'en-US';

/**
 * The time zone and locale an app in the playground is given, to its host
 * and its painter alike: always the visitor's own zone; the samples' locale
 * for a listed sample, and the visitor's own locale for anything else (a
 * document of their own).
 */
export function samplePlace(name: string, visitor: { timeZone: string; locale: string }): { timeZone: string; locale: string } {
  return SAMPLE_ORDER.includes(name) ? { timeZone: visitor.timeZone, locale: SAMPLE_LOCALE } : { timeZone: visitor.timeZone, locale: visitor.locale };
}

/** The name the entry for a document of the visitor's own goes by in the address (`?example=own`); no example may take it. */
export const OWN = 'own';

/** The person a sample is opened for when it names nobody. */
export const DEFAULT_PEOPLE: readonly [SamplePerson, SamplePerson] = [
  { id: 'pat', name: 'Pat Example' },
  { id: 'sam', name: 'Sam Example' },
];

export const SAMPLE_WORDS: Readonly<Record<string, SampleWords>> = {
  'component-gallery': { line: 'Every built-in control, page by page: words and figures, inputs, forms, lists and tables, charts, layout and a canvas.' },
  'stackfall': { line: 'A falling-blocks game on a canvas: symbols, groups, motion paced by one rule, and keys and touch buttons.' },
  'table-for-two': { line: 'A booking card for a restaurant: a day, a time and a party size, and a photo on top that travels inside the app’s own file.' },
  'front-desk': { line: 'A visitor sign-in book, one document in English, Arabic and Japanese: its own table of texts, plural forms, right to left in Arabic.' },
  'orrery': { line: 'The Solar System in motion: groups turned by a rule each second, gradients, and planets picked by pointer or keys.' },
  'five-in-a-row': { line: 'Five in a row against a computer whose move is code in a sandbox: stones as symbols that glide into place.' },
  'rosette': { line: 'A pattern studio: sliders and a palette place one petal, drawn once as a symbol, in turned rings that glide.' },
  'slide': { line: 'The sliding tile puzzle on a canvas: tiles that glide by their ids, a sweep of color, and each move in words.' },
  'grid-sketch': { line:'A pixel editor on a canvas with pointer and key events: tools, layers, undo, a design system of its own and pictures saved as files.' },
  'purchase-approval': {
    line: 'A flow with approvals: requests over the limit go to the manager, then finance, with roles, shared state and a timed escalation.',
    people: [
      { id: 'u-0388', name: 'Sam Ortiz' },
      { id: 'u-0412', name: 'Marisol Vega' },
    ],
    together: 'Sam asks to buy something over the limit; Marisol, his manager, decides',
  },
  'support-dashboard': {
    line: 'Sections, figures in the title band, a searchable table whose tickets open beside it, and a chart by priority.',
    together: 'Two people on one help desk, each in a window of their own',
  },
  'word-game': { line: 'A game drawn on a canvas, with a timer, pointer and key events, and a word list run as code in a sandbox.' },
  'trip-planner': { line: 'One app inside another: costs, dates and things to do for a trip, with Trip savings included as a part.' },
  'site-inspection': { line: 'A checklist that works with no signal: photos, files, location, and reports sent once there is a connection.' },
  'expense-agent': { line: 'Built for an agent: typed tools, policy checks and a confirmation, with a small screen of what was filed and paid.' },
  'trip-savings': { line: 'Money arriving in savings accounts toward a goal and a date, with progress, a weekly amount and milestones.' },
  'book-club': { line: 'One app inside another on the core catalog alone: a reading list whose finished books drive the Goal card it includes.' },
  'goal': { line: 'A card made to be included: a count toward a goal, inputs an app can drive, a goal of its own and a value it gives back.' },
  'support-dashboard-premium': { line: 'A chart from a vendor’s catalog with a fallback: this host cannot draw it, so the core chart stands in.' },
};
