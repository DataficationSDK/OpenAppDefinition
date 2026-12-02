/**
 * Every sample of the playground, in a real browser: it starts in the shell
 * (the permission sheet approved where it asks), draws without a control
 * that failed, and nothing is asked of another web address, by the page,
 * its windows or the code worker, also in a page whose Content Security
 * Policy would let a request through. A changed document that asks for a web
 * service is refused inside the app's own flow, and the request is never
 * made.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { pkg } from './helpers.ts';
import { SAMPLE_ORDER } from '../playground/samples.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  // A page that embeds the playground with no Content Security Policy of its own, so that only the playground keeps requests in.
  const open = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>No policy</title><link rel="stylesheet" href="/playground.css"><script type="module" src="/playground.js"></script><style>html, body { margin: 0; height: 100%; }</style></head><body><oad-playground class="oadpg-root"></oad-playground></body></html>`;
  server = await serve(dir, '/', { '/open/': { body: open } });
  browser = await Browser.start(CHROME as string, 1440, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the list holds every sample, the most telling first, each with its name and a line', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html`);
  const listed = (await b.value("[...window.__pg.ui().querySelectorAll('.oadpg > .oadpg-rail .oadpg-sample')].map((a) => ({ name: a.dataset.sample, title: a.querySelector('.oadpg-sample-name').textContent, line: a.querySelector('.oadpg-sample-line').textContent, href: a.getAttribute('href') }))")) as { name: string; title: string; line: string; href: string }[];
  assert.deepEqual(listed.map((x) => x.name), [...SAMPLE_ORDER]);
  assert.equal(listed[0]?.title, 'Component gallery');
  // A sample whose name points at its own table of texts is listed by the name its default language gives it.
  assert.equal(listed.find((x) => x.name === 'front-desk')?.title, 'Front desk');
  for (const x of listed) assert.ok(!x.title.trim().startsWith('='), `${x.name} is listed by a name a person reads`);
  for (const x of listed) {
    assert.ok(x.line.length > 30 && x.line.length < 140, `${x.name} has one line`);
    assert.match(x.href, new RegExp(`\\?example=${x.name}$`), 'each is a link to its own address, to share');
  }
  // With no sample named, the first one runs.
  await b.waitFor('the first sample', "window.__pg.state() === 'ready'", 30_000);
  assert.match(String(await b.value("window.__pg.ui().querySelector('.oadpg-current-name').textContent")), /Component gallery/);
});

for (const name of SAMPLE_ORDER) {
  test(`${name} starts in the shell and draws without a control that failed`, { skip: SKIP }, async () => {
    const b = browser as Browser;
    const problems = b.problems.length;
    const together = name === 'purchase-approval' ? '&people=2' : '';
    // In a page with no policy of its own, so that a request the playground made would be sent and seen.
    await b.open(`${server?.origin}/open/?example=${name}${together}`);
    await b.waitFor('the app or its sheet', "window.__pg.state() === 'ready' || window.__pg.state() === 'failed' || !!window.__pg.dialog()", 30_000);
    await b.approve();
    await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
    const windows = together === '' ? 1 : 2;
    for (let i = 0; i < windows; i++) {
      await until(`the drawing of window ${i + 1}`, async () => ((await b.value(`window.__pg.drawn(${i})`)) as number) > 3, 15_000);
      assert.deepEqual(await b.value(`window.__pg.failed(${i})`), [], 'no control failed to draw');
      assert.equal(await b.value(`!!window.__pg.appRoot(${i}).querySelector('.oad-shell-closed')`), false, 'the app opened');
    }
    assert.deepEqual(b.problems.slice(problems), [], 'the page threw nothing and logged no error');
    assert.equal(await b.value("window.__pg.check()"), 'passes', 'the sample as it came passes the check');
  });
}

test('the support dashboard answers from its tickets: a search narrows the list to what it finds, and Clear filters brings the rest back', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=support-dashboard`);
  await b.waitFor('the app or its sheet', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
  // The ticket with the latest activity leads the list of open tickets.
  await b.waitFor('the open tickets', "/Need to change account owner/.test(window.__pg.appText())", 15_000);
  await b.press('the search box', "window.__pg.appField('Words in the subject')");
  await b.type('refund');
  await b.press('Search', "window.__pg.appButton('Search')");
  await b.waitFor('the tickets the search finds', "/Asked for a refund, got store credit/.test(window.__pg.appText()) && !/Need to change account owner/.test(window.__pg.appText())", 15_000);
  assert.doesNotMatch(String(await b.value('window.__pg.appText()')), /Order stuck at customs since October/, 'a ticket the words are not in is not listed');
  await b.press('Clear filters', "window.__pg.appButton('Clear filters')");
  await b.waitFor('the open tickets again', "/Need to change account owner/.test(window.__pg.appText())", 15_000);
});

test('five in a row asks nothing and plays: a press on the board places a stone, and the computer answers with its code', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=five-in-a-row`);
  await b.waitFor('the app to run', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  assert.equal(await b.value('!!window.__pg.dialog()'), false, 'nothing is asked: the computer’s code runs in the sandbox, which reaches nothing');
  const said = "(() => { const p = window.__pg.appRoot().querySelector('.oad-c-canvas > p[aria-live]'); return p ? p.textContent : ''; })()";
  await b.waitFor('the board', "!!window.__pg.appRoot().querySelector('canvas.oad-c-canvas-board')", 15_000);
  assert.match(String(await b.value(said)), /You play black/, 'the board says who plays which stones');
  // The middle of the board is a crossing; a press goes to the nearest one.
  await b.press('the board', "window.__pg.appRoot().querySelector('canvas.oad-c-canvas-board')");
  await b.waitFor('the person’s stone', `/^Black at [A-K]\\d+\\./.test(${said})`, 15_000);
  await b.waitFor('the computer’s answer', `/White at [A-K]\\d+\\. Your turn\\./.test(${said})`, 15_000);
  assert.deepEqual(await b.value('window.__pg.failed()'), [], 'no control failed to draw');
});

test('no sample asked another origin for anything', { skip: SKIP }, async () => {
  const b = browser as Browser;
  assert.ok(b.requests.length > 40, 'the requests were recorded');
  assert.deepEqual(elsewhere(b.requests, (server as Served).origin), []);
});

test('a changed document that asks for a web service is refused inside the app, and no request leaves the page, even one with no policy', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const s = server as Served;
  b.requests.length = 0;
  await b.open(`${s.origin}/open/?example=component-gallery`);
  await b.waitFor('the gallery', "window.__pg.state() === 'ready'", 30_000);
  // An app that reads today's exchange rate from a web service when it opens.
  const converter = readFileSync(join(pkg, '../authoring/test/look-apps/converter/app.oad.json'), 'utf8');
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.select(); document.execCommand('insertText', false, ${JSON.stringify(converter)}); })()`);
  await b.waitFor('the sheet of the changed app', "!!window.__pg.dialog() || window.__pg.check() === 'fails'", 30_000);
  assert.notEqual(await b.value('window.__pg.check()'), 'fails', String(await b.value('JSON.stringify(window.__pg.findings())')));
  assert.match(String(await b.value('window.__pg.dialog().textContent')), /api\.frankfurter\.app/, 'the sheet says where the app sends data');
  await b.approve();
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
  await until('the playground to say it sent nothing', async () => /The app asked to reach https:\/\/api\.frankfurter\.app\. The playground sends nothing to other addresses, so the request was not made\./.test(String(await b.value("window.__pg.ui().querySelector('.oadpg-stage-note').textContent"))), 15_000);
  assert.equal(await b.value("!!window.__pg.appRoot().querySelector('.oad-shell-closed')"), false, 'the app runs, and handles the refusal itself');
  assert.deepEqual(elsewhere(b.requests, s.origin), [], 'nothing was asked of the web service');
});
