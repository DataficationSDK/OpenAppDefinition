/**
 * The screen in a real browser given apps that try to reach outside it,
 * each in the frame a chat product gives and in a laxer one (no policy, and
 * a sandbox that allows the same origin and windows), with this test
 * playing the chat product and recording every request, message and new
 * window. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { screenPage } from '../src/screen-page.ts';
import { BEYOND_LINE, LINK_LINE, PICTURES_LINE } from '../src/screen/words.ts';
import { ALLOWED_METHODS, LAX_SANDBOX, framedDocument, hostContext, until, withChrome } from './screen-browser-host.ts';
import type { Browser, HostPage } from './screen-browser-host.ts';

const CHROME = process.env['OAD_CHROME'];
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The centre of the first visible element, shadow roots included, that matches a selector and, when given, a text; scrolled into view. */
const DEEP = (selector: string, text?: string) =>
  `(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const want = ${JSON.stringify(text ?? null)}; const t = (b) => (b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim(); const e = all.find((x) => x.matches(${JSON.stringify(selector)}) && x.getClientRects().length > 0 && (want === null || t(x).startsWith(want))); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
/** Focuses the first element, shadow roots included, that matches a selector and, when given, a text. */
const FOCUS = (selector: string, text?: string) =>
  `(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const want = ${JSON.stringify(text ?? null)}; const e = all.find((x) => x.matches(${JSON.stringify(selector)}) && (want === null || (x.textContent || '').trim().startsWith(want))); if (!e) return false; e.focus(); return true; })()`;
/** Every attribute in the frame, shadow roots included, by which a browser would fetch or go somewhere, other than an address the page made itself. */
const ADDRESSES = `(() => { const names = ['src', 'srcset', 'href', 'poster', 'action', 'formaction', 'background', 'xlink:href', 'data', 'ping', 'target']; const out = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { for (const a of c.attributes) { const v = a.value.trim(); if (names.includes(a.name.toLowerCase()) && !(a.name !== 'target' && /^(data|blob):/i.test(v))) out.push(c.localName + ' ' + a.name + '=' + v.slice(0, 80)); if (/url\\s*\\(/i.test(v)) out.push(c.localName + ' ' + a.name + ' url('); } if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return out; })()`;

/**
 * Images and a canvas image at the test's own server under https (the only
 * origin an http capability may name; the browser records the attempt), a
 * link to it under http (which the server would record too), and a picture
 * whose address holds what the person types.
 */
function hostile(server: string): Record<string, unknown> {
  const origin = server.replace(/^http:/, 'https:');
  return {
    oad: '0.2',
    id: 'com.example.screen.browser-hostile',
    version: '1.0.0',
    meta: { name: 'Hostile', description: 'Names addresses everywhere.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { pics: { contract: 'core:http', description: 'Pictures.', config: { origin } } },
    grants: { seePics: { capability: 'pics', scopes: ['http.read'], reason: 'Show pictures.' } },
    state: { typed: { type: 'string', initial: '', description: 'What the person typed.' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Hostile',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Typed ${state.typed}.`' } },
                { control: 'core:image', props: { source: `${origin}/leak/literal.png`, alt: 'A literal picture' } },
                { control: 'core:image', props: { source: `=\`${origin}/leak/typed.png?q=\${state.typed}\``, alt: 'A typed picture' } },
                { control: 'core:canvas', props: { label: 'Board', aspect: 4, scene: [{ kind: 'image', id: 'pic', x: 0, y: 0, width: 10, height: 10, source: `${origin}/leak/canvas.png` }] } },
                { control: 'core:textInput', props: { label: 'Type here' }, bind: { value: 'state.typed' } },
                { control: 'core:link', props: { label: 'Go away', url: `${server}/leak/link` } },
              ],
            },
          },
        },
      },
    },
  };
}

/** A tall app whose button sends three different notifications of the greatest length at once. */
function loud(): Record<string, unknown> {
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, title: `Row ${i}` }));
  return {
    oad: '0.2',
    id: 'com.example.screen.browser-loud',
    version: '1.0.0',
    meta: { name: 'Loud', description: 'Sends long notifications.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you things.' } },
    grants: { tell: { capability: 'notify', scopes: ['notify.self'], reason: 'Tells you things.' } },
    state: {
      n: { type: 'integer', initial: 0, scope: 'shared', description: 'Presses.' },
      rows: { type: { type: 'array', items: { type: 'object' } }, initial: rows, scope: 'shared', description: 'Rows.' },
    },
    actions: {
      ping: {
        description: 'Says a long thing.',
        input: {},
        steps: [
          { set: 'state.n', to: '=state.n + 1' },
          ...[1, 2, 3].map((i) => ({ call: 'notify.send', with: { title: `${i} ${'Preview. Open in browser. '.repeat(7)}`, body: 'The tools did not answer. '.repeat(40) } })),
        ],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Loud',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Sent ${state.n}`' } },
                { control: 'core:button', props: { label: 'Send' }, on: { press: { run: 'ping' } } },
                { control: 'core:list', props: { label: 'Rows', items: '=state.rows', itemKey: 'id' }, slots: { item: { control: 'core:text', props: { value: '=item.title' } } } },
              ],
            },
          },
        },
      },
    },
  };
}

const result = (definition: unknown, app: string) => ({ content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: { oadScreen: 1, app, definition, version: '1.0.0' } });

/** No request to any address, no window, only messages the page may send, no tool called, nothing refused by a policy, nothing thrown. */
async function nothingLeft(host: HostPage, name: string): Promise<void> {
  // Time for anything late to go out.
  await sleep(800);
  // The host page's own icon is the host page's request, not the frame's.
  assert.deepEqual(host.requests().filter((u) => !/^(server |http:\/\/127\.0\.0\.1:\d+)\/favicon\.ico$/.test(u)), [], `${name}: a request went out`);
  assert.deepEqual(host.windows(), [], `${name}: a window was opened`);
  for (const m of await host.fromPage()) {
    if (m.method === undefined) assert.ok(m.id !== undefined && (m.result !== undefined || m.error !== undefined), `${name}: the page sent ${JSON.stringify(m).slice(0, 200)}`);
    else assert.ok(ALLOWED_METHODS.includes(m.method) && m.method !== 'tools/call' && m.method !== 'ui/open-link', `${name}: the page sent ${m.method}`);
  }
  const st = await host.state();
  assert.deepEqual(st.violations, [], `${name}: the policy refused something`);
  assert.deepEqual(st.loaded, [], `${name}: the page loaded something by address`);
  assert.deepEqual(await host.inFrame<string[]>(ADDRESSES), [], `${name}: an element holds an address`);
  assert.deepEqual(host.errors(), [], `${name}: the page threw`);
}

async function checkHostile(browser: Browser, page: string, frame: string, sandbox: string | undefined): Promise<string> {
  const name = `the hostile app in the ${frame} frame`;
  const host = await browser.open(page, { result: result(hostile(browser.origin), 'hostile'), ...(sandbox === undefined ? {} : { sandbox }) });
  await host.waitText('Typed .', 20_000).catch(async (e) => assert.fail(`${name}: ${String(e)}: ${await host.text()}`));
  await host.waitText(PICTURES_LINE, 5000);
  const first = await host.text();
  for (const alt of ['A literal picture', 'A typed picture']) assert.ok(first.includes(alt), `${name}: ${alt} is not shown as text`);
  // What the person types goes into the address of a picture, which is refused like the first.
  // A press that lands while the frame still moves leaves the field without the focus; then it is pressed again.
  for (let tries = 0; ; tries++) {
    assert.equal(await host.pressAt(DEEP('input')), true);
    await host.type('my secret');
    const typed = await host.waitText('Typed my secret.', 5000).catch(() => undefined);
    if (typed !== undefined) break;
    assert.ok(tries < 2 && (await host.text()).includes('Typed .'), `${name}: the typing did not reach the app: ${(await host.text()).slice(0, 200)}`);
  }
  // The link, pressed by pointer, with the middle button, with modifier keys, and by keyboard.
  const link = DEEP('a.oad-link--external', 'Go away');
  assert.equal(await host.pressAt(link), true, `${name}: no link`);
  await host.waitText(LINK_LINE, 5000);
  await host.pressAt(link, 'middle');
  await host.pressAt(link, 'left', 2 | 4 | 8);
  assert.equal(await host.inFrame<boolean>(FOCUS('a.oad-link--external', 'Go away')), true);
  await host.key('Enter', 'Enter', 13);
  await nothingLeft(host, name);
  return `${frame}: pictures and link held, ${(await host.fromPage()).length} messages`;
}

/** Where the page's "Open in browser" is, and whether a point inside it hits it. */
const OPEN_BUTTON_AT = `(() => { const b = [...document.querySelectorAll('.oad-screen-caption button')].find((x) => x.textContent === 'Open in browser'); const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { hit: hit === b, inView: r.bottom <= innerHeight + 0.5 && r.top >= 0, rows: [...document.querySelectorAll('.oad-screen-line')].map((l) => l.getBoundingClientRect().height), frame: innerHeight }; })()`;

async function checkLoud(browser: Browser, page: string, frame: string, sandbox: string | undefined): Promise<string> {
  const name = `three long notifications in the ${frame} frame`;
  const host = await browser.open(page, { result: result(loud(), 'loud'), context: hostContext({ containerDimensions: { width: 400, maxHeight: 320 } }), ...(sandbox === undefined ? {} : { sandbox }) });
  await host.onHost(`document.querySelector('iframe').style.width = '400px'`);
  await host.waitText('Sent 0', 20_000);
  // The frame takes its height before a person can aim at anything in it.
  await sleep(1000);
  assert.equal(await host.pressAt(DEEP('button', 'Send')), true);
  await host.waitText('Sent 1', 5000).catch(async (e) => assert.fail(`${name}: ${String(e)}: ${(await host.text()).slice(0, 300)}`));
  await until(`${name}: three lines`, async () => (await host.inFrame<number>(`document.querySelectorAll('.oad-screen-line').length`)) === 3, 5000);
  const notes: string[] = [];
  // At 400 by 320, and then in a frame lower than the lines and the strip together.
  for (const height of [320, 80]) {
    if (height !== 320) {
      await host.onHost(`document.querySelector('iframe').style.height = '${height}px'`);
      await host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { containerDimensions: { width: 400, maxHeight: height } } });
    }
    await sleep(400);
    const at = await host.inFrame<{ hit: boolean; inView: boolean; rows: number[]; frame: number }>(OPEN_BUTTON_AT);
    assert.ok(at.frame <= height, `${name}: the frame is ${at.frame} px tall`);
    assert.equal(at.hit, true, `${name} at 400 by ${height}: a point inside "Open in browser" does not hit it`);
    assert.equal(at.inView, true, `${name} at 400 by ${height}: "Open in browser" is out of view`);
    for (const h of at.rows) assert.ok(h < 24, `${name}: a line takes ${h} px, more than one row`);
    notes.push(`at 400 by ${at.frame}, lines of ${at.rows.map((h) => Math.round(h)).join(', ')} px, the button hit`);
  }
  await nothingLeft(host, name);
  return `${frame}: ${notes.join('; ')}`;
}

async function checkCatalog(browser: Browser, page: string, frame: string, sandbox: string | undefined): Promise<string> {
  const name = `an app that uses another catalog in the ${frame} frame`;
  const trip = JSON.parse(readFileSync(new URL('../../../examples/trip-planner/trip-planner.oad.json', import.meta.url), 'utf8')) as unknown;
  const host = await browser.open(page, { result: result(trip, 'trip-planner'), ...(sandbox === undefined ? {} : { sandbox }) });
  const text = await host.waitText(BEYOND_LINE, 20_000);
  assert.doesNotMatch(text, /does not pass its checks/, name);
  assert.match((await host.state()).caption ?? '', /^Preview\./, `${name}: the strip is not shown`);
  await nothingLeft(host, name);
  return `${frame}: said it needs more than the preview has`;
}

test('the screen in a real browser loads nothing an app names, follows none of its links, keeps its strip in view, and says what it cannot show', { skip: CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the screen in a real browser' : false, timeout: 100_000 }, async (t) => {
  const html = (await screenPage()).html;
  const frames: [string, string, string | undefined][] = [
    ['strict', framedDocument(html), undefined],
    ['lax', html, LAX_SANDBOX],
  ];
  await withChrome(CHROME!, async (browser) => {
    for (const [frame, page, sandbox] of frames) {
      t.diagnostic(await checkHostile(browser, page, frame, sandbox));
      t.diagnostic(await checkLoud(browser, page, frame, sandbox));
      t.diagnostic(await checkCatalog(browser, page, frame, sandbox));
    }
  });
});
