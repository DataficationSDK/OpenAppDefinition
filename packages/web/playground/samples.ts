/**
 * The samples the playground holds: their order, the row of four offered
 * over the app and the groups of the full list, the words it says about each
 * (which of the format's abilities the app shows, what it is for, what it
 * runs on here), and the people of a sample that is about more than one
 * person. The suggested change of each sample in the row is in
 * `changes.ts`. The build adds each sample's name, icon and description from
 * its definition and fails when an example of the repository with a visual
 * surface is missing here.
 */

/** One person the playground opens an app for. */
export interface SamplePerson {
  id: string;
  name: string;
}

/** The groups the full list of samples is shown in, in this order, with their headings. */
export type SampleGroup = 'everyday' | 'play' | 'build';
export const SAMPLE_GROUPS: readonly { group: SampleGroup; heading: string }[] = [
  { group: 'everyday', heading: 'Everyday' },
  { group: 'play', heading: 'Games and drawing' },
  { group: 'build', heading: 'For people who build apps' },
];

/** What the playground says about a sample, beside what its definition says. */
export interface SampleWords {
  /** One line on what the app shows of the format, shown over its document. */
  line: string;
  /** One everyday line on what the app is for, shown on its tile and its card. */
  tile: string;
  /** The group of the full list it is shown in. */
  group: SampleGroup;
  /** What it runs on here, said under the app; `RUNS_ON` when it says nothing of its own. */
  runsOn?: string;
  /** Said on its tile when the app opens on a permission question in the playground. */
  asks?: string;
  /**
   * False for a sample the playground does not offer: it is in no row, in no
   * list and not counted, and it opens only when an address or a page names
   * it (`?example=`, or `example` on an element with `show="app"`).
   */
  offered?: false;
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
  /** The app's description, from its definition, or null. */
  about: string | null;
}

/**
 * Every sample the playground holds, in the order of its full list: the four
 * of the row first, then the rest of each group. The build fails when an
 * example of the repository with a visual surface is missing here.
 */
export const SAMPLE_ORDER: readonly string[] = [
  'trip-savings',
  'book-club',
  'support-dashboard',
  'table-for-two',
  'front-desk',
  'trip-planner',
  'site-inspection',
  'purchase-approval',
  'expense-agent',
  'stackfall',
  'five-in-a-row',
  'word-game',
  'slide',
  'orrery',
  'rosette',
  'grid-sketch',
  'component-gallery',
  'goal',
  'support-dashboard-premium',
];

/** The samples offered in a row over the app, in this order. */
export const SAMPLE_ROW: readonly string[] = ['trip-savings', 'book-club', 'support-dashboard', 'table-for-two'];

/** The sample the playground opens when neither the address nor the browser names one. */
export const FIRST_SAMPLE = 'trip-savings';

/** What a sample runs on here, when it says nothing of its own. */
export const RUNS_ON = 'Running in this page with sample data. Nothing leaves the page.';

/** What a document of the visitor's own runs on here. */
export const RUNS_ON_OWN = 'Running in this page with no sample data. Nothing leaves the page.';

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
  'trip-savings': {
    line: 'Money arriving in savings accounts toward a goal and a date, with progress, a weekly amount and milestones.',
    tile: 'Money for a trip toward a goal and a date, and how much to put aside each week.',
    group: 'everyday',
    runsOn: 'Running in this page with sample data. A demonstration bank stands in for yours, so it opens without asking and nothing leaves the page.',
  },
  'book-club': {
    line: 'One app inside another on the core catalog alone: a reading list whose finished books drive the Goal card it includes.',
    tile: 'A club’s reading list: reading now, up next and finished, with who picked each.',
    group: 'everyday',
    runsOn: 'Running in this page with the club’s books as the file starts them. Nothing leaves the page.',
  },
  'support-dashboard': {
    line: 'Sections, figures in the title band, a searchable table whose tickets open beside it, and a chart by priority.',
    tile: 'The team’s open support tickets: counts, a searchable list and an overview by priority.',
    group: 'everyday',
    runsOn: 'Running in this page with sample tickets standing in for a help desk. Nothing leaves the page.',
    together: 'Two people on one help desk, each in a window of their own',
  },
  'table-for-two': {
    line: 'A booking card for a restaurant: a day, a time and a party size, and a photo on top that travels inside the app’s own file.',
    tile: 'Ask a small restaurant for a table: a day, a time and how many people.',
    group: 'everyday',
    runsOn: 'Running in this page. The photo travels inside the file, and asking for a table sends nothing anywhere.',
  },
  'front-desk': {
    line: 'A visitor sign-in book, one document in English, Arabic and Japanese: its own table of texts, plural forms, right to left in Arabic.',
    tile: 'A visitor sign-in book in English, Arabic and Japanese, with a badge number for each visitor.',
    group: 'everyday',
  },
  'trip-planner': {
    line: 'One app inside another: costs, dates and things to do for a trip, with Trip savings included as a part.',
    tile: 'Where and when, what it costs and what still needs doing, with Trip savings inside.',
    group: 'everyday',
  },
  'site-inspection': {
    line: 'A checklist that works with no signal: photos, files, location, and reports sent once there is a connection.',
    tile: 'A safety checklist that works with no signal and sends reports once there is a connection.',
    group: 'everyday',
  },
  'purchase-approval': {
    line: 'A flow with approvals: requests over the limit go to the manager, then finance, with roles, shared state and a timed escalation.',
    tile: 'Requests over the limit go to the manager, then finance, with a record of every decision.',
    group: 'everyday',
    runsOn: 'Running in this page. It tells other people when a request waits for them and runs while nobody has it open, so it asks two permissions before it opens.',
    asks: 'Asks permission first',
    people: [
      { id: 'u-0388', name: 'Sam Ortiz' },
      { id: 'u-0412', name: 'Marisol Vega' },
    ],
    together: 'Sam asks to buy something over the limit; Marisol, his manager, decides',
  },
  'expense-agent': {
    line: 'Built for an agent: typed tools, policy checks and a confirmation, with a small screen of what was filed and paid.',
    tile: 'Files receipts as expenses against a policy. Built for an agent, with a small screen for you.',
    group: 'everyday',
  },
  'stackfall': {
    line: 'A falling-blocks game on a canvas: symbols, groups, motion paced by one rule, and keys and touch buttons.',
    tile: 'A falling-blocks game where a star in a cleared row clears its column.',
    group: 'play',
  },
  'five-in-a-row': {
    line: 'Five in a row against a computer whose move is code in a sandbox: stones as symbols that glide into place.',
    tile: 'The old board game, five stones in a line, against the computer.',
    group: 'play',
  },
  'word-game': {
    line: 'A game drawn on a canvas, with a timer, pointer and key events, and a word list run as code in a sandbox.',
    tile: 'A quick word game for car rides: find words in the letters before the clock runs out.',
    group: 'play',
  },
  'slide': {
    line: 'The sliding tile puzzle on a canvas: tiles that glide by their ids, a sweep of color, and each move in words.',
    tile: 'The sliding tile puzzle, three by three or four by four.',
    group: 'play',
  },
  'orrery': {
    line: 'The Solar System in motion: groups turned by a rule each second, gradients, and planets picked by pointer or keys.',
    tile: 'The eight planets going round the Sun at their true pace against each other.',
    group: 'play',
  },
  'rosette': {
    line: 'A pattern studio: sliders and a palette place one petal, drawn once as a symbol, in turned rings that glide.',
    tile: 'Move a few sliders and pick a palette, and the canvas draws a rosette.',
    group: 'play',
  },
  'grid-sketch': {
    line: 'A pixel editor on a canvas with pointer and key events: tools, layers, undo, a design system of its own and pictures saved as files.',
    tile: 'Draw small pictures square by square, with layers and undo, and save them as SVG.',
    group: 'play',
  },
  'component-gallery': {
    line: 'Every built-in control, page by page: words and figures, inputs, forms, lists and tables, charts, layout and a canvas.',
    tile: 'Every built-in control on eight pages, each with a live example to try.',
    group: 'build',
    // The gallery has a page of its own on the website; an address that names it still opens it here.
    offered: false,
  },
  'goal': {
    line: 'A card made to be included: a count toward a goal, inputs an app can drive, a goal of its own and a value it gives back.',
    tile: 'A count toward a goal on one card, made to be included in other apps.',
    group: 'build',
  },
  'support-dashboard-premium': {
    line: 'A chart from a vendor’s catalog with a fallback: this host cannot draw it, so the core chart stands in.',
    tile: 'The support dashboard with a chart from a vendor’s catalog, and the core chart standing in.',
    group: 'build',
  },
};

/** The samples a visitor is offered: every one the playground holds but those it opens only by name. */
export function offeredSamples<T extends { offered?: false }>(all: readonly T[]): T[] {
  return all.filter((x) => x.offered !== false);
}
