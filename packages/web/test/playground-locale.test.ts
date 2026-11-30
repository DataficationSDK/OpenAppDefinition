/**
 * The locale and zone the playground gives an app, in a browser whose
 * language is German and whose zone has another date than UTC at this
 * moment. A listed sample is written in American English, so its values
 * are formatted that way, by its expressions and by the painter alike, while
 * it counts its days in the visitor's zone. A document of the visitor's own
 * is formatted in the visitor's language.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;
let zone = '';

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir);
  browser = await Browser.start(CHROME as string, 1440, 900);
  const b = browser;
  // At any moment either Kiritimati (UTC+14) or Pago Pago (UTC-11) has a date other than UTC's.
  const now = new Date();
  zone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => dateIn(now, z) !== dateIn(now, 'UTC')) as string;
  await b.send('Emulation.setTimezoneOverride', { timezoneId: zone });
  await b.send('Emulation.setLocaleOverride', { locale: 'de-DE' });
  // The page's language, `navigator.language`, follows the languages the browser asks pages in.
  const { userAgent } = (await b.send('Browser.getVersion', {}, null)) as { userAgent: string };
  await b.send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: 'de-DE,de' });
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The calendar date of an instant in a zone, as `YYYY-MM-DD`. */
function dateIn(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Days from one calendar date to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

test('a listed sample reads in American English in a German browser, and counts its days in the visitor\'s zone', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=trip-savings`);
  assert.equal(await b.value('navigator.language'), 'de-DE', 'the page is German');
  assert.equal(await b.value('Intl.DateTimeFormat().resolvedOptions().timeZone'), zone);
  await b.waitFor('the app or its sheet', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
  // The sample's bank books its first deposit a few seconds after it opens.
  await b.waitFor('the first deposit', "/Transfer from checking/.test(window.__pg.appText())", 20_000);
  const today = dateIn(new Date(), zone);
  const year = Number(today.slice(0, 4));
  const target = Number(today.slice(5, 7)) < 6 ? `${year}-06-21` : `${year + 1}-06-21`;
  const text = String(await b.value('window.__pg.appText()'));
  // Worked out by the app's expressions.
  assert.match(text, new RegExp(`to go by June 21, ${target.slice(0, 4)}\\. Putting aside \\$[\\d,]+\\.\\d\\d a week gets you there\\.`));
  assert.match(text, /Bank deposits checked now\./);
  assert.match(text, /\$175 of \$5,000 \(4%\)/);
  // Formatted by the painter: the figures and the deposit's date in the table.
  assert.match(text, /Still to save\s+\$4,825\s+Put aside each week\s+\$[\d,]+\.\d\d/);
  const deposited = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${today}T12:00:00Z`));
  assert.match(text, new RegExp(`${deposited}\\s+\\$175\\s+Transfer from checking`));
  assert.doesNotMatch(text, /jetzt|\d \$|\d,\d\d \$|Juni|Dez\./, 'nothing is formatted the German way');
  // Counted in the visitor's zone.
  assert.match(text, new RegExp(`Days to go\\s+${daysBetween(today, target)}\\b`));
});

test('a document of the visitor\'s own is formatted in the visitor\'s language, by its expressions and by the painter', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const own = {
    oad: '0.2',
    id: 'com.example.own-place',
    version: '1.0.0',
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    meta: { name: 'Own place', description: 'A number and a date.' },
    state: { day: { type: 'date', initial: '2026-03-14' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Own place',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Worked out: ${formatNumber(1234.5)} on ${formatDate(state.day, \'long\')}`' } },
                { control: 'core:stat', props: { label: 'Drawn', value: 1234.5 } },
                { control: 'core:table', props: { label: 'Days', items: [{ id: 'a', day: '=state.day' }], columns: [{ field: 'day', label: 'Day', format: 'date' }] } },
              ],
            },
          },
        },
      },
    },
  };
  await b.open(`${server?.base}playground.html?example=own`);
  await b.waitFor('the editor', '!!window.__pg.editor()', 30_000);
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.select(); document.execCommand('insertText', false, ${JSON.stringify(JSON.stringify(own, null, 2))}); })()`);
  await b.waitFor('the app to run', "window.__pg.state() === 'ready' && /Worked out/.test(window.__pg.appText())", 30_000);
  const text = String(await b.value('window.__pg.appText()'));
  assert.match(text, /Worked out: 1\.234,5 on 14\. März 2026/);
  assert.match(text, /Drawn\s+1\.234,5/);
  assert.match(text, /Day\s+14\. März/, 'the table formats the date the German way');
  assert.doesNotMatch(text, /1,234\.5|March|Mar 14/);
});
