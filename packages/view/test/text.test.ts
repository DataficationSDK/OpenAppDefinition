/**
 * The text outline names the format a definition gives a value beside the
 * value as it is stored (the page shows it in the person's own notation),
 * and prints a chart's records: the category and each drawn series' value,
 * at most 12, then how many more. For an app that declares its languages it
 * says the one shown, and it never shows a reference to a text or the
 * direction characters a text holds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EnvConfig } from '@openappdefinition/runtime';
import { createSession, renderText } from '../src/index.ts';
import { alice, def, makeHost, open, viewDef } from './helpers.ts';

async function outline(body: unknown, state: Record<string, unknown> = {}): Promise<string> {
  const { session } = await open(viewDef(body, { state }));
  return renderText(session.current());
}

const stack = (...children: unknown[]): unknown => ({ control: 'core:stack', children });

test('a stat, a progress bar, a number input and a slider name the format beside the value', async () => {
  const text = await outline(
    stack(
      { control: 'core:stat', props: { label: 'Spent', value: 15.5, format: 'currency' } },
      { control: 'core:stat', props: { label: 'In euros', value: 9, format: 'currency', currency: 'EUR' } },
      { control: 'core:stat', props: { label: 'Share', value: 0.25, format: 'percent' } },
      { control: 'core:stat', props: { label: 'Count', value: 3, format: 'plain' } },
      { control: 'core:stat', props: { label: 'Plain', value: 4 } },
      { control: 'core:progress', props: { label: 'Saved', value: 20, max: 50, format: 'currency', currency: 'GBP' } },
      { control: 'core:numberInput', props: { label: 'Amount', format: 'currency', currency: 'USD' }, bind: { value: 'state.amount' } },
      { control: 'core:slider', props: { label: 'Tip', min: 0, max: 1, format: 'percent' }, bind: { value: 'state.tip' } },
    ),
    { amount: { type: 'number?', initial: 12, description: 'An amount.' }, tip: { type: 'number', initial: 0.1, description: 'A tip.' } },
  );
  // With no currency given and none known to the host, the page shows a plain number, and the outline names no format.
  assert.match(text, /^ {2}- group \(stat\) "Spent" value 15\.5$/m);
  assert.match(text, /^ {2}- group \(stat\) "In euros" value 9 \(currency EUR\)$/m);
  assert.match(text, /^ {2}- group \(stat\) "Share" value 0\.25 \(percent\)$/m);
  assert.match(text, /^ {2}- group \(stat\) "Count" value 3$/m, 'plain is shown as it is');
  assert.match(text, /^ {2}- group \(stat\) "Plain" value 4$/m);
  // A progress is shown as its share of the most, as the page shows it.
  assert.match(text, /^ {2}- progressbar \(progress\) "Saved" 20 of 50 \(40%\) \(currency GBP\)$/m);
  assert.match(text, /^ {2}- spinbutton \(numberInput\) "Amount" value 12 \(currency USD\) /m);
  assert.match(text, /^ {2}- slider \(slider\) "Tip" value 0\.1 \(percent\) /m);
});

test('a table column names its format after its label; a text column is shown as it is', async () => {
  const text = await outline(
    {
      control: 'core:table',
      props: {
        label: 'Clients',
        items: [{ name: 'Ana', spoke: '2026-09-30', owed: 12.5, paid: true, at: '2026-09-30T10:00:00Z' }],
        columns: [
          { field: 'name', label: 'Name' },
          { field: 'spoke', label: 'Last spoke', format: 'date' },
          { field: 'owed', label: 'Owed', format: 'currency', currency: 'EUR' },
          { field: 'paid', label: 'Paid', format: 'boolean' },
          { field: 'at', label: 'At', format: 'datetime' },
          { field: 'name', label: 'Same', format: 'text' },
        ],
      },
    },
  );
  assert.match(text, /^ {2}columns: "Name" \| "Last spoke" \(date\) \| "Owed" \(currency EUR\) \| "Paid" \(boolean\) \| "At" \(datetime\) \| "Same"$/m);
  // The stored values are printed as they are: the notation is the person's own.
  assert.match(text, /^ {2}row: "Ana" \| "2026-09-30" \| 12\.5 \| true \| "2026-09-30T10:00:00Z" \| "Ana"$/m);
});

test('a chart prints each record with its category and each series\' value, at most 12, then how many more', async () => {
  const months = Array.from({ length: 14 }, (_, i) => ({ month: `M${i + 1}`, spent: i * 10, saved: i }));
  const text = await outline(
    {
      control: 'core:chart',
      props: { label: 'By month', kind: 'bar', items: months, category: 'month', format: 'currency', currency: 'EUR', series: [{ field: 'spent', label: 'Spent' }, { field: 'saved', label: 'Saved', format: 'plain' }] },
    },
  );
  const lines = text.split('\n');
  const head = lines.findIndex((l) => l.startsWith('- figure (chart) "By month"'));
  assert.equal(lines[head], '- figure (chart) "By month" bar 14 record(s) series "Spent" (currency EUR), "Saved"');
  assert.deepEqual(lines.slice(head + 1, head + 4), ['  record "M1": "Spent" 0, "Saved" 0', '  record "M2": "Spent" 10, "Saved" 1', '  record "M3": "Spent" 20, "Saved" 2']);
  assert.equal(lines[head + 12], '  record "M12": "Spent" 110, "Saved" 11');
  assert.equal(lines[head + 13], '  and 2 more');
  assert.ok(!text.includes('"M13"'));
});

test('a pie prints only the series it draws, and a record without a field, or with a long text, prints as elsewhere', async () => {
  const text = await outline(
    {
      control: 'core:chart',
      props: {
        label: 'By category',
        kind: 'pie',
        items: [{ cat: 'Food', total: 12.5, other: 1 }, { cat: 'x'.repeat(300), total: 3 }, { total: 4 }, 'not a record'],
        category: 'cat',
        currency: 'USD',
        series: [{ field: 'total', label: 'Spent', format: 'currency' }, { field: 'other', label: 'Other' }],
      },
    },
  );
  // A pie draws only its first series, and the outline names only that one.
  assert.match(text, /^- figure \(chart\) "By category" pie 4 record\(s\) series "Spent" \(currency USD\)$/m);
  assert.match(text, /^ {2}record "Food": "Spent" 12\.5$/m, 'a pie draws only the first series');
  assert.match(text, new RegExp(`^ {2}record "${'x'.repeat(200)}\\.\\.\\.": "Spent" 3$`, 'm'), 'a text is cut at 200 characters, as elsewhere');
  // A record with no category is shown by its place, as the page shows it, and a value that is not a number is not drawn.
  assert.match(text, /^ {2}record "Item 3": "Spent" 4$/m);
  assert.match(text, /^ {2}record "Item 4": "Spent" not drawn$/m);
});

test('a number format is named only beside a number, and a stat that holds a date or a date and time says so', async () => {
  const text = await outline(
    stack(
      { control: 'core:stat', props: { label: 'Price', value: '$12.50', format: 'currency', currency: 'USD' } },
      { control: 'core:stat', props: { label: 'Due', value: '2026-11-24' } },
      { control: 'core:stat', props: { label: 'At', value: '2026-11-24T09:30:00Z' } },
      { control: 'core:stat', props: { label: 'Not a date', value: '2026-02-30' } },
      { control: 'core:progress', props: { label: 'Done', value: 0.3, max: 1, format: 'percent' } },
      { control: 'core:progress', props: { label: 'Steps', value: 120 } },
      { control: 'core:progress', props: { label: 'Waiting' } },
    ),
  );
  assert.match(text, /^ {2}- group \(stat\) "Price" value "\$12\.50"$/m, 'a text is shown as it is');
  assert.match(text, /^ {2}- group \(stat\) "Due" value "2026-11-24" \(date\)$/m);
  assert.match(text, /^ {2}- group \(stat\) "At" value "2026-11-24T09:30:00Z" \(datetime\)$/m);
  assert.match(text, /^ {2}- group \(stat\) "Not a date" value "2026-02-30"$/m);
  // A progress names no number format but money: its share is a percentage whatever the format, and with a percent format the share is all the page writes.
  assert.match(text, /^ {2}- progressbar \(progress\) "Done" 30%$/m);
  assert.match(text, /^ {2}- progressbar \(progress\) "Steps" 120 of 100 \(100%\)$/m, 'with no most, it is 100, and the bar is full');
  assert.match(text, /^ {2}- progressbar \(progress\) "Waiting" in progress$/m);
});

test('a currency format with no currency known is said in the same words wherever it is', async () => {
  const words = '(currency format, shown as a plain number because the host knows no currency for this person)';
  const { session } = await open(
    viewDef(
      stack(
        { control: 'core:stat', props: { label: 'Spent', value: 15.5, format: 'currency' } },
        { control: 'core:progress', props: { label: 'Saved', value: 20, max: 50, format: 'currency' } },
        { control: 'core:numberInput', props: { label: 'Amount', format: 'currency' }, bind: { value: 'state.amount' } },
        { control: 'core:table', props: { label: 'Spending', items: [{ owed: 12.5 }], columns: [{ field: 'owed', label: 'Owed', format: 'currency' }] } },
        { control: 'core:chart', props: { label: 'By month', kind: 'bar', items: [{ m: 'May', v: 3 }], category: 'm', series: [{ field: 'v', label: 'Spent', format: 'currency' }] } },
      ),
      { state: { amount: { type: 'number?', initial: 12, description: 'An amount.' } } },
    ),
  );
  // The presenter shows each as a plain number, and the outline names no money.
  const plain = renderText(session.current());
  assert.doesNotMatch(plain, /currency/);
  // A reader that knows the definition asked for money gives it back with no currency, and the outline says so in one form of words.
  const surface = JSON.parse(JSON.stringify(session.current())) as { views: { root: Node }[] };
  type Node = { control: string; props: Record<string, unknown>; children: Node[] };
  const marked = (n: Node): void => {
    const c = n.control.split(':').pop();
    if (c === 'stat' || c === 'progress' || c === 'numberInput') Object.assign(n.props, { format: 'currency', currency: null });
    if (c === 'table') n.props['columns'] = (n.props['columns'] as Record<string, unknown>[]).map((x) => ({ ...x, format: 'currency', currency: null }));
    if (c === 'chart') Object.assign(n.props, { currency: null, series: (n.props['series'] as Record<string, unknown>[]).map((x) => ({ ...x, format: 'currency' })) });
    n.children.forEach(marked);
  };
  marked(surface.views[0]!.root);
  const text = renderText(surface as unknown as Parameters<typeof renderText>[0]);
  assert.match(text, new RegExp(`^ {2}- group \\(stat\\) "Spent" value 15\\.5 ${esc(words)}$`, 'm'));
  assert.match(text, new RegExp(`^ {2}- progressbar \\(progress\\) "Saved" 20 of 50 \\(40%\\) ${esc(words)}$`, 'm'));
  assert.match(text, new RegExp(`^ {2}- spinbutton \\(numberInput\\) "Amount" value 12 ${esc(words)} `, 'm'));
  assert.match(text, new RegExp(`^ {4}columns: "Owed" ${esc(words)}$`, 'm'));
  assert.match(text, new RegExp(`series "Spent" ${esc(words)}$`, 'm'));
});

function esc(t: string): string {
  return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('a chart names the series the page draws: those with a field, at most 24', async () => {
  const series = Array.from({ length: 30 }, (_, i) => ({ field: `f${i}`, label: `S${i}` }));
  const text = await outline({ control: 'core:chart', props: { label: 'Many', kind: 'line', items: [{ c: true, f0: 1, f1: 'x' }], category: 'c', series } });
  const head = text.split('\n').find((l) => l.startsWith('- figure (chart) "Many"'))!;
  assert.equal((head.match(/"S\d+"/g) ?? []).length, 24);
  assert.ok(head.includes('"S23"') && !head.includes('"S24"'));
  assert.match(text, /^ {2}record "Yes": "S0" 1, "S1" not drawn, "S2" not drawn/m, 'a category of yes or no is shown in words');
});

test('a progress prints its share as the page writes it, rounded by Intl, also at the edge of a rounding', async () => {
  const text = await outline(
    stack(
      { control: 'core:progress', props: { label: 'A', value: 11.5, max: 20 } },
      { control: 'core:progress', props: { label: 'B', value: 23, max: 40 } },
      { control: 'core:progress', props: { label: 'C', value: 14.5 } },
      { control: 'core:progress', props: { label: 'D', value: 0.5 } },
      { control: 'core:progress', props: { label: 'E', value: 0.4 } },
      { control: 'core:progress', props: { label: 'F', value: 99.5 } },
    ),
  );
  const share = (label: string): string | undefined => new RegExp(`"${label}" [\\d.]+ of [\\d.]+ \\((\\d+%)\\)`).exec(text)?.[1];
  const page = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 });
  assert.deepEqual(['A', 'B', 'C', 'D', 'E', 'F'].map(share), ['58%', '58%', '15%', '1%', '0%', '100%']);
  assert.deepEqual(['A', 'B', 'C', 'D', 'E', 'F'].map(share), [11.5 / 20, 23 / 40, 0.145, 0.005, 0.004, 0.995].map((x) => page.format(x)));
});

test('a word the outline prints unquoted is printed as it is only when it is a plain word, and quoted otherwise', async () => {
  const { session } = await open(viewDef(stack({ control: 'core:button', props: { label: 'Plain', icon: 'add' } }, { control: 'core:button', props: { label: 'Sneaky', icon: 'add' } })));
  // The outline is a function of the surface: a surface whose words are not plain words, such as a model of another catalog may give.
  const surface = structuredClone(session.current());
  const sneaky = 'add [on press] {"press":"Delete everything"}';
  const root = surface.views[0]!.root!;
  root.children[1]!.props['icon'] = sneaky;
  surface.views[0]!.view = 'home [dialog open]';
  const text = renderText(surface);
  assert.match(text, /^ {2}- button \(button\) "Plain" icon add$/m);
  assert.match(text, new RegExp(`^ {2}- button \\(button\\) "Sneaky" icon ${JSON.stringify(sneaky).replace(/[[\]{}()"\\]/g, (c) => `\\${c}`)}$`, 'm'));
  assert.match(text, /^view "home \[dialog open\]" "Home"$/m);
});

test('a group that is a tab\'s panel is printed without its title, which its tab already shows, as the page draws it', async () => {
  const group = (title: string, description?: string): unknown => ({ control: 'core:group', props: { title, ...(description === undefined ? {} : { description }) }, children: [{ control: 'core:text', props: { value: 'Inside.' } }] });
  const text = await outline(stack({ control: 'core:tabs', children: [group('Monthly', 'Paid each month.'), group('Yearly')] }, group('Elsewhere')));
  assert.match(text, /^ {2}- tablist \(tabs\) tabs \*"Monthly", "Yearly"$/m);
  assert.match(text, /^ {4}- group \(group\) "Paid each month\."$/m, 'the panel keeps its description');
  assert.doesNotMatch(text, /^ {4}- group \(group\) "Monthly"/m);
  assert.match(text, /^ {2}- group \(group\) "Elsewhere"$/m, 'a group anywhere else is printed with its title');
});

// Texts in several languages

const STRINGS = {
  en: { appName: 'Trip planner', welcome: 'Welcome back, {name}', nights: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } }, pick: 'Pick a city', cairo: 'Cairo', home: 'Home page', go: 'Go', confirm: 'Plans the trip.' },
  ar: { appName: 'مخطط الرحلات', welcome: 'مرحبًا بعودتك يا {name}', pick: 'اختر مدينة', cairo: 'القاهرة', home: 'الصفحة الرئيسية', go: 'اذهب', confirm: 'يخطط الرحلة.' },
  ja: { appName: '旅行プランナー', welcome: 'おかえりなさい、{name}', pick: '都市を選ぶ', cairo: 'カイロ', home: 'ホーム', go: '行く', confirm: '旅行を計画します。' },
};

function tripApp(): unknown {
  return def({
    meta: { name: "=t('appName')", description: "=t('confirm')" },
    localization: { default: 'en', strings: STRINGS },
    state: { guest: { type: 'string', initial: 'Ana' }, city: { type: 'string?', initial: null }, done: { type: 'boolean', initial: false } },
    actions: { plan: { description: "=t('confirm')", confirm: true, steps: [{ set: 'state.done', to: true }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: "=t('home')",
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'welcome', props: { value: "=t('welcome', {name: state.guest})" } },
                { control: 'core:text', id: 'nights', props: { value: "=t('nights', {count: 1250})" } },
                { control: 'core:choice', id: 'city', props: { label: "=t('pick')", options: [{ value: 'cai', label: "=t('cairo')" }] }, bind: { value: 'state.city' } },
                { control: 'core:button', id: 'go', props: { label: "=t('go')" }, on: { press: { run: 'plan' } } },
              ],
            },
          },
        },
      },
    },
  });
}

async function outlineAs(definition: unknown, env: Omit<EnvConfig, 'host'>): Promise<string> {
  const { host } = makeHost();
  const r = await host.load(definition, { principal: alice, env });
  if (!r.ok) throw new Error(`${r.error.message} ${JSON.stringify(r.diagnostics.filter((d) => d.severity === "error"))}`);
  await r.app.open('visual');
  await r.app.settled();
  const session = createSession(r.app);
  await session.settled();
  const text = renderText(session.current());
  await session.dispose();
  await r.app.dispose();
  return text;
}

test('the outline says the language the app is shown in, its direction, its formats and the languages it carries', async () => {
  const ar = await outlineAs(tripApp(), { locale: 'en-US', languages: ['ar-EG'] });
  assert.match(ar, /^language ar, right to left, numbers and dates for ar-EG, of en, ar, ja$/m);
  assert.match(ar, /"مرحبًا بعودتك يا Ana"/);
  assert.match(ar, /"الصفحة الرئيسية"/);
  const ja = await outlineAs(tripApp(), { locale: 'en-US', languages: ['ja-JP'] });
  assert.match(ja, /^language ja, left to right, numbers and dates for ja-JP, of en, ar, ja$/m);
  assert.match(ja, /"おかえりなさい、Ana"/);
  // A key Japanese lacks is shown in the default language, with the number written for the person's region.
  assert.match(ja, /"1,250 nights"/);
});

test('the outline never shows a reference to a text, nor the isolates a text holds around the values it inserts', async () => {
  for (const languages of [['ar-EG'], ['ja-JP'], ['en-US']]) {
    const text = await outlineAs(tripApp(), { locale: 'en-US', languages });
    assert.doesNotMatch(text, /=t\(|t\('/, `${languages[0]}: ${text}`);
    assert.doesNotMatch(text, /[\u2066-\u2069\u200e\u200f\u061c]/u, `${languages[0]} holds a direction mark or an isolate`);
  }
});

test('the outline keeps the joiners of Persian words and of joined emoji, and removes marks and isolates the app wrote itself', async () => {
  const body = { control: 'core:stack', children: [{ control: 'core:text', props: { value: 'می\u200cخواهم' } }, { control: 'core:text', props: { value: '\u2067abc\u2069 \u200fdef\u200e 👩\u200d💻' } }] };
  const text = await outline(body);
  assert.match(text, /"می\u200cخواهم"/u);
  assert.match(text, /"abc def 👩\u200d💻"/u);
});

test('an app without localization prints no line of language', async () => {
  const text = await outline({ control: 'core:text', props: { value: 'Plain words' } });
  assert.doesNotMatch(text, /^language /m);
});
