/**
 * Notifications in a real browser: the host's page in Chrome shows the
 * notice of a notification the app sent, its `Open` shows the view it
 * names, and one sent while no page was open is shown when the page opens.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { approveInTerminal, runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP, until } from './chrome.ts';
import { TITLE, noticeApp } from './notice-app.ts';

/** The notices on the page, its shadow roots included: each one's title, body, and whether it holds a link or markup. */
const NOTICES = `(() => { const out = []; const walk = (r) => { for (const c of r.querySelectorAll('*')) { if (c.classList && c.classList.contains('oad-toast')) out.push({ id: c.getAttribute('data-id'), app: c.querySelector('.oad-toast-app')?.textContent, title: c.querySelector('.oad-toast-title')?.textContent, body: c.querySelector('.oad-toast-body')?.textContent ?? '', marked: c.querySelector('a, b, img') !== null }); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return out; })()`;

interface Notice {
  id: string;
  app: string;
  title: string;
  body: string;
  marked: boolean;
}

test('in Chrome a notification sent while no page was open is shown when it opens; a press that sends one shows its notice, and Open shows the view it names', { skip: SKIP, timeout: 100_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, noticeApp());
  const data = join(dir, 'data');
  // Approved beforehand, so the agent can send before any page is open and the page opens straight to the app.
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const lines: string[] = [];
  const running = await runApp({ definition: path, data, log: (l) => lines.push(l), agent: true });
  t.after(() => running.close());
  await running.ready;

  // Sent with no page open: by the agent acting for the owner.
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  assert.notEqual((await client.callTool({ name: 'remindNowhere', arguments: {} })).isError, true);

  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes('Remind me'));
  await until('the page to say it shows notifications', () => (lines.some((l) => l.includes('show notifications')) ? true : null));
  const waiting = await until('the waiting notice', async () => {
    const list = (await browser.value(NOTICES)) as Notice[];
    return list.length === 1 ? list : null;
  });
  assert.equal(waiting[0]!.title, 'Nowhere');
  assert.equal(waiting[0]!.app, 'Reminders');
  await browser.waitText('the agent line', (s) => s.includes('An agent acting for you started this: Agent.'));
  await browser.press('✕');
  await until('the notice dismissed', async () => (((await browser.value(NOTICES)) as Notice[]).length === 0 ? true : null));

  // A press in the app sends one: its notice shows, with the app's words as text.
  await browser.press('Remind me');
  const shown = await until('the notice', async () => {
    const list = (await browser.value(NOTICES)) as Notice[];
    return list.length === 1 ? list[0] : null;
  });
  assert.equal(shown.title, TITLE);
  assert.ok(shown.body.startsWith('It is due on Friday. <b>Bold</b> https://example.com/pay'), shown.body);
  assert.equal(shown.marked, false, 'no markup and no link in a notice');

  // Open shows the view it names, with its input.
  await browser.press('Open');
  await browser.waitText('the view it names', (s) => s.includes('item rent'));
  assert.equal(((await browser.value(NOTICES)) as Notice[]).length, 0);
});
