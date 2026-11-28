/**
 * The screen in a real browser, with this test playing the chat product.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANNOT_SHOW, packScript, screenPage } from '../src/screen-page.ts';
import { checkApp, checkCannot, checkPolicy, checkQuiet, FAKE_ADDRESS, framedDocument, withChrome } from './screen-browser-host.ts';
import type { AppCase } from './screen-browser-host.ts';

const CHROME = process.env['OAD_CHROME'];
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A small app: a count and a button that adds one. */
export function counter(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.screen-counter',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts presses.' },
    uses: { catalogs: { core: CORE } },
    state: { count: { type: 'integer', initial: 0, scope: 'shared', description: 'Presses so far.' } },
    actions: { addOne: { description: 'Adds one to the count.', input: {}, steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Counter',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Count ${state.count}`' } },
                { control: 'core:button', props: { label: 'Add one' }, on: { press: { run: 'addOne' } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** A long app: a button above a list of eighty rows. */
export function longList(): Record<string, unknown> {
  const rows = Array.from({ length: 80 }, (_, i) => ({ id: `r${i + 1}`, title: `Row number ${i + 1}` }));
  return {
    oad: '0.2',
    id: 'com.example.screen-long',
    version: '1.0.0',
    meta: { name: 'Long list', description: 'Eighty rows.' },
    uses: { catalogs: { core: CORE } },
    state: {
      rows: { type: { type: 'array', items: { type: 'object' } }, initial: rows, scope: 'shared', description: 'The rows.' },
      marked: { type: 'string', initial: 'no', scope: 'shared', description: 'Whether the rows are marked.' },
    },
    actions: { markAll: { description: 'Marks every row.', input: {}, steps: [{ set: 'state.marked', to: 'yes' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Long list',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Marked ${state.marked}`' } },
                { control: 'core:button', props: { label: 'Mark all' }, on: { press: { run: 'markAll' } } },
                { control: 'core:list', props: { label: 'Rows', items: '=state.rows', itemKey: 'id' }, slots: { item: { control: 'core:text', props: { value: '=item.title' } } } },
              ],
            },
          },
        },
      },
    },
  };
}

const CASES: AppCase[] = [
  { name: 'a small app', data: { oadScreen: 1, app: 'counter', definition: counter(), version: '1', address: FAKE_ADDRESS }, expect: 'Count 0', press: 'Add one', after: 'Count 1', tall: false },
  { name: 'a long app', data: { oadScreen: 1, app: 'long-list', definition: longList(), version: '1', address: FAKE_ADDRESS }, expect: 'Row number 80', press: 'Mark all', after: 'Marked yes', tall: true },
];

test('the screen in a real browser draws the app, sends only what it may, and keeps its own words in view', { skip: CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the screen in a real browser' : false, timeout: 300_000 }, async (t) => {
  // The page as it is served: packed.
  const page = (await screenPage()).html;
  assert.match(page, /var PACKED = "/);
  const html = framedDocument(page);
  // The same page with other text in the place of the packed bundle.
  const carrying = (packed: string) => framedDocument(page.replace(/var PACKED = "[^"]*"/, () => `var PACKED = "${packed}"`));
  const whole = /var PACKED = "([^"]*)"/.exec(page)![1]!;
  await withChrome(CHROME!, async (browser) => {
    for (const c of CASES) t.diagnostic(await checkApp(browser, html, c));
    t.diagnostic(await checkQuiet(browser, html));
    t.diagnostic(await checkPolicy(browser, carrying(packScript('try { eval("1"); window.__probe = "eval ran"; } catch (e) { window.__probe = e.name; } document.body.append("the probe ran");'))));
    t.diagnostic(
      await checkCannot(
        browser,
        [
          ['a damaged text', carrying(`${whole.slice(0, 1000)}AAAAAAAAAAAA${whole.slice(1012)}`)],
          ['a script that throws while it is added', carrying(packScript('document.body.append("half drawn"); throw new Error("the script failed");'))],
        ],
        CANNOT_SHOW,
      ),
    );
  });
});
