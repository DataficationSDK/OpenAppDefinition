/**
 * What a person reads, as far as a look can tell it: a value the page
 * formats is printed as stored with its format named beside it, and a
 * chart prints its records. A currency format with no currency, on a host
 * that knows none (a look's host knows none), is shown as a plain number,
 * and nothing is named.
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
  assert.match(text, /\n {4}- group \(stat\) "In your currency" value 52\.5\n/, 'with no currency known, a plain number');
  assert.match(text, /\n {4}- figure \(chart\) "By category" pie 2 record\(s\) series "Spent" \(currency EUR\)\n {6}record "Food": "Spent" 12\.5\n {6}record "Fun": "Spent" 40\n/);
  assert.match(text, /\n {6}columns: "Day" \(date\) \| "What" \| "Amount" \(currency EUR\)\n {6}row: "2026-11-02" \| "Lunch" \| 12\.5\n/);
});
