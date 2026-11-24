/**
 * The text outline names the format a definition gives a value beside the
 * value as it is stored (the page shows it in the person's own notation),
 * and prints a chart's records: the category and each drawn series' value,
 * at most 12, then how many more.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderText } from '../src/index.ts';
import { open, viewDef } from './helpers.ts';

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
  assert.match(text, /^ {2}- progressbar \(progress\) "Saved" 20 of 50 \(currency GBP\)$/m);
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
  assert.match(text, /^- figure \(chart\) "By category" pie 4 record\(s\) series "Spent" \(currency USD\), "Other"$/m);
  assert.match(text, /^ {2}record "Food": "Spent" 12\.5$/m, 'a pie draws only the first series');
  assert.match(text, new RegExp(`^ {2}record "${'x'.repeat(200)}\\.\\.\\.": "Spent" 3$`, 'm'), 'a text is cut at 200 characters, as elsewhere');
  assert.match(text, /^ {2}record none: "Spent" 4$/m);
  assert.match(text, /^ {2}record none: "Spent" none$/m);
});
