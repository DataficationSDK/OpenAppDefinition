/**
 * What a person reads, as far as a look can tell it: a value the page
 * formats is printed as stored with its format named beside it, and a
 * chart prints its records. A currency format with no currency, on a host
 * that knows none (a look's host knows none), is shown as a plain number,
 * and the look says so in one form of words wherever it is.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

function spendingApp(): Record<string, unknown> {
  const spent = [
    { day: '2026-11-02', what: 'Lunch', category: 'Food', amount: 12.5 },
    { day: '2026-11-05', what: 'Concert', category: 'Fun', amount: 40 },
  ];
  return {
    oad: '0.2',
    id: 'com.example.look-format',
    version: '1.0.0',
    meta: { name: 'Spending', description: 'What was spent.' },
    uses: { catalogs: { core: CORE } },
    state: {
      spent: { type: { type: 'array', items: { type: 'object' } }, initial: spent, description: 'What was spent.' },
      total: { type: 'number', derive: 'state.spent.sumBy(e, e.amount)', description: 'All of it.' },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Spending',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:stat', props: { label: 'Spent', value: '=state.total', format: 'currency', currency: 'EUR' } },
                { control: 'core:stat', props: { label: 'In your currency', value: '=state.total', format: 'currency' } },
                { control: 'core:chart', props: { label: 'By category', kind: 'pie', items: '=state.spent', category: 'category', currency: 'EUR', series: [{ field: 'amount', label: 'Spent', format: 'currency' }] } },
                { control: 'core:table', props: { label: 'All', items: '=state.spent', columns: [{ field: 'day', label: 'Day', format: 'date' }, { field: 'what', label: 'What' }, { field: 'amount', label: 'Amount', format: 'currency', currency: 'EUR' }] } },
              ],
            },
          },
        },
      },
    },
  };
}

test('a look names the format beside a value and prints a chart\'s records', async (t) => {
  const r = await look({ definition: writeApp(t, spendingApp()) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  const text = lookText(r);
  assert.match(text, /\n {4}- group \(stat\) "Spent" value 52\.5 \(currency EUR\)\n/);
  assert.match(text, /\n {4}- group \(stat\) "In your currency" value 52\.5 \(currency format, shown as a plain number because the host knows no currency for this person\)\n/, 'with no currency known, a plain number, and the look says why');
  assert.match(text, /\n {4}- figure \(chart\) "By category" pie 2 record\(s\) series "Spent" \(currency EUR\)\n {6}record "Food": "Spent" 12\.5\n {6}record "Fun": "Spent" 40\n/);
  assert.match(text, /\n {6}columns: "Day" \(date\) \| "What" \| "Amount" \(currency EUR\)\n {6}row: "2026-11-02" \| "Lunch" \| 12\.5\n/);
});

test('a currency format with no currency is said in the same words for a stat, a number input, a progress, a table column and a chart series', async (t) => {
  const definition = spendingApp();
  const body = ((definition['surfaces'] as Record<string, Record<string, Record<string, Record<string, unknown>>>>)['visual']!['views']!['home']!['body'] as { children: unknown[] });
  body.children = [
    { control: 'core:stat', props: { label: 'Spent', value: '=state.total', format: 'currency' } },
    { control: 'core:numberInput', props: { label: 'Budget', format: 'currency' }, bind: { value: 'state.budget' } },
    { control: 'core:progress', props: { label: 'Of the budget', value: '=state.total', max: 100, format: 'currency' } },
    { control: 'core:table', props: { label: 'All', items: '=state.spent', columns: [{ field: 'what', label: 'What' }, { field: 'amount', label: 'Amount', format: 'currency' }] } },
    { control: 'core:chart', props: { label: 'By category', kind: 'bar', items: '=state.spent', category: 'category', series: [{ field: 'amount', label: 'Spent', format: 'currency' }] } },
    { control: 'core:stat', props: { label: 'Count', value: 2, format: 'plain' } },
  ];
  (definition['state'] as Record<string, unknown>)['budget'] = { type: 'number?', initial: 100, description: 'The budget.' };
  const r = await look({ definition: writeApp(t, definition) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  const text = lookText(r);
  const words = '(currency format, shown as a plain number because the host knows no currency for this person)';
  for (const line of [
    `- group (stat) "Spent" value 52.5 ${words}`,
    `- spinbutton (numberInput) "Budget" value 100 ${words} [bound value]`,
    `- progressbar (progress) "Of the budget" 52.5 of 100 (53%) ${words}`,
    `columns: "What" | "Amount" ${words}`,
    `- figure (chart) "By category" bar 2 record(s) series "Spent" ${words}`,
  ]) assert.ok(text.split('\n').some((l) => l.trim() === line), `${line}\n${text}`);
  // A plain format, as the definition gave it, is not said to be money.
  assert.match(text, /\n {4}- group \(stat\) "Count" value 2\n/);
});

test('the money words are said for the column or the series that asked for money, by its place, and follow the format as the screen was drawn', async (t) => {
  const definition = spendingApp();
  const body = ((definition['surfaces'] as Record<string, Record<string, Record<string, Record<string, unknown>>>>)['visual']!['views']!['home']!['body'] as { children: unknown[] });
  body.children = [
    // Two columns and two series of one field: one asks for money, the other for a plain number.
    { control: 'core:table', props: { label: 'All', items: '=state.spent', columns: [{ field: 'amount', label: 'Raw', format: 'number' }, { field: 'amount', label: 'Money', format: 'currency' }] } },
    { control: 'core:chart', props: { label: 'Both', kind: 'bar', items: '=state.spent', category: 'category', series: [{ field: 'amount', label: 'Raw', format: 'plain' }, { field: 'amount', label: 'Money', format: 'currency' }] } },
    // A currency given as an expression that comes out as none: the screen shows a plain number.
    { control: 'core:stat', props: { label: 'No code', value: 4, format: 'currency', currency: '=null' } },
    // A currency given as an expression that comes out as a code: the screen shows money.
    { control: 'core:stat', props: { label: 'Euros', value: 4, format: 'currency', currency: "='EUR'" } },
    // A format given as an expression leaves no trace of money once shown plain: no words rather than wrong ones.
    { control: 'core:stat', props: { label: 'Either', value: 4, format: "='currency'" } },
  ];
  const r = await look({ definition: writeApp(t, definition) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  const text = lookText(r);
  const words = '(currency format, shown as a plain number because the host knows no currency for this person)';
  for (const line of [
    `columns: "Raw" (number) | "Money" ${words}`,
    `- figure (chart) "Both" bar 2 record(s) series "Raw", "Money" ${words}`,
    `- group (stat) "No code" value 4 ${words}`,
    '- group (stat) "Euros" value 4 (currency EUR)',
    '- group (stat) "Either" value 4',
  ]) assert.ok(text.split('\n').some((l) => l.trim() === line), `${line}\n${text}`);
});
