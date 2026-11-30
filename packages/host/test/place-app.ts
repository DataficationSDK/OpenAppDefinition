/**
 * A small app for the tests of a page's place: it shows, side by side, what
 * the app formats itself in its expressions and a table the painter
 * formats, both from the session's environment.
 */
import { CORE } from './helpers.ts';

export function placeApp(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.place',
    version: '1.0.0',
    meta: { name: 'Place', description: 'Shows where and when the person is.' },
    uses: { catalogs: { core: CORE } },
    state: {
      setUpOn: { type: 'string', initial: '=env.today', scope: 'shared', description: 'The date the app was set up on.' },
      opened: { type: 'string', initial: '', description: 'The zone and language the app last opened in.' },
    },
    rules: {
      opening: { description: 'Notes where the app opened.', when: { lifecycle: 'open' }, do: [{ set: 'state.opened', to: '=`${env.timezone} ${env.locale}`' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Place',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'said', props: { value: '=`zone ${env.timezone} locale ${env.locale} today ${env.today} long ${formatDate(env.now, "long")} number ${formatNumber(1234.5)} set up ${state.setUpOn} opened ${state.opened} end`' } },
                {
                  control: 'core:table',
                  id: 'table',
                  props: {
                    label: 'Moments',
                    items: '=[{day: env.today, when: env.now, amount: 1234.5}]',
                    columns: [
                      { field: 'day', label: 'Day', format: 'date' },
                      { field: 'when', label: 'When', format: 'datetime' },
                      { field: 'amount', label: 'Amount', format: 'number' },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    },
    ...extra,
  };
}

/** What the app's own line says, read from its text. */
export interface Said {
  zone: string;
  locale: string;
  today: string;
  long: string;
  number: string;
  setUp: string;
  opened: string;
}

export function readSaid(text: string): Said | undefined {
  const m = /zone (\S+) locale (\S+) today (\S+) long (.+?) number (.+?) set up (\S+) opened (.*?) end/.exec(text);
  if (m === null) return undefined;
  return { zone: m[1]!, locale: m[2]!, today: m[3]!, long: m[4]!, number: m[5]!, setUp: m[6]!, opened: m[7]! };
}

/** The calendar date of an instant in a zone, as `YYYY-MM-DD`. */
export function dateIn(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** A zone whose date is not the date of this process's own zone at this moment: one of two zones a day apart. */
export function zoneOfAnotherDate(): string {
  const now = new Date();
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => dateIn(now, z) !== dateIn(now, own)) as string;
}
