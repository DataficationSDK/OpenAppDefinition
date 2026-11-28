/**
 * The app's main navigation measured in a real browser: the shell is bundled
 * with the page, drawn in headless Chrome with sections given to it, and its
 * boxes are read back. The sidebar that scrolls inside itself, the chosen
 * section brought into view, a label cut on one line, the narrow form and
 * its panel, and the strip of icons the sidebar folds to, remembered when
 * the page is loaded again. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { build } from 'esbuild';
import type { NavigationSectionItem, ResolvedNavigation, ResolvedSurface, Section } from '@openappdefinition/view';
import { pkg } from './helpers.ts';
import { endChrome } from './playground-browser.ts';
import { node, view } from './paint-helpers.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to measure the navigation in a real browser' : false;

/** The page: a shell for the surface it is given; a choice of section is recorded and answered by the test. */
const ENTRY = `
import { createShell } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
let surface = null;
let shell;
const listeners = new Set();
window.__chosen = [];
const session = {
  current: () => surface,
  subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  event: async () => ({ ok: true }), input: async () => ({ ok: true }), back: async () => ({ ok: true }), setMode: async () => ({ ok: true }),
  chooseSection: async (key) => { window.__chosen.push(key); return { ok: true }; }, answer: async () => ({ ok: true }), setShown: async () => ({ ok: true }), dispose: async () => {},
};
const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 50))));
window.__open = (o) => {
  shell?.dispose();
  const stage = document.getElementById('stage');
  stage.replaceChildren();
  shell = createShell(stage, { mode: 'light', app: { name: 'Chat', icon: 'chat' }, activationDelayMs: 0, appKey: o.appKey, ...(o.frame ? { sections: o.frame } : {}) });
  if (o.surface) { surface = o.surface; shell.connect(session, undefined, { inputDelayMs: 0 }); }
  return frames();
};
window.__push = (s) => { surface = s; for (const l of [...listeners]) l(s); return frames(); };
window.__S = () => shell.root.shadow;
window.__box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
`;

class Protocol {
  private id = 0;
  private buffer = '';
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private readonly input: Writable;
  constructor(input: Writable, output: Readable) {
    this.input = input;
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i: number;
      while ((i = this.buffer.indexOf('\0')) >= 0) {
        const msg = JSON.parse(this.buffer.slice(0, i)) as { id?: number; result?: unknown; error?: { message: string } };
        this.buffer = this.buffer.slice(i + 1);
        if (msg.id === undefined) continue;
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error !== undefined) p?.reject(new Error(msg.error.message));
        else p?.resolve(msg.result);
      }
    });
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = ++this.id;
    this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  }
}

let dir = '';
let server: Server | undefined;
let chrome: ChildProcess | undefined;
let cdp: Protocol;
let session = '';
let address = '';

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-navigation-browser-'));
  writeFileSync(join(dir, 'entry.js'), ENTRY);
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}</style></head><body><div id="stage"></div><script type="module" src="page.js"></script></body></html>';
  const page = readFileSync(join(dir, 'page.js'));
  server = createServer((req, res) => {
    if (req.url === '/page.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(page);
    else if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' }).end(html);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  chrome = spawn(CHROME!, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  cdp = new Protocol(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable);
  const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
  session = (await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await cdp.send('Page.enable', {}, session);
  await cdp.send('Runtime.enable', {}, session);
  await load(1280, 700);
});

after(async () => {
  if (chrome !== undefined) {
    await endChrome(chrome, () => cdp.send('Browser.close'));
  }
  await new Promise<void>((r) => (server === undefined ? r() : server.close(() => r())));
  // The browser's helper processes can still write into the profile for a moment after it ends.
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function evaluate<T = unknown>(expression: string): Promise<T> {
  const r = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails !== undefined) throw new Error(String(r.exceptionDetails.exception?.description ?? 'the page failed'));
  return r.result.value as T;
}

async function size(width: number, height: number): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, session);
}

/** Loads the page again, as a person does, and waits for its script. */
async function load(width: number, height: number): Promise<void> {
  await size(width, height);
  await cdp.send('Page.navigate', { url: address }, session);
  for (let i = 0; i < 200 && (await evaluate('typeof window.__open === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
}

async function key(name: string, code: number): Promise<void> {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code }, session);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code }, session);
}

async function pressAt(x: number, y: number): Promise<void> {
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }, session);
}

interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
const box = (selector: string): Promise<Box> => evaluate<Box>(`window.__box(window.__S().querySelector(${JSON.stringify(selector)}))`);
const row = (k: string): string => `.oad-shell-section[data-key="${k}"]`;

const sec = (k: string, label: string, extra: Partial<Section> = {}): Section => ({ key: k, view: 'channel', label, icon: null, count: null, current: false, ...extra });
const one = (...at: number[]): NavigationSectionItem => ({ kind: 'section', sections: at, leftOut: 0 });

/** Activity, then a group of `n` channels, the one at `current` chosen. */
function channels(n: number, current: number): ResolvedSurface {
  const sections = [sec('activity', 'Activity', { view: 'activity', icon: 'notification' }), ...Array.from({ length: n }, (_, i) => sec(`c${i + 1}`, i === 1 ? 'Design reviews and long discussions about naming things' : `channel-${i + 1}`, { count: i === 0 ? 3 : i === 1 ? 120 : null }))].map((s, i) => ({ ...s, current: i === current }));
  const navigation: ResolvedNavigation = { items: [one(0), { kind: 'group', heading: 'Channels', items: [one(...sections.slice(1).map((_, i) => i + 1))] }], leftOut: 0 };
  return view(node('text', { value: 'Hi' }, { key: `${current}:/` }), { visit: current + 1, sections, navigation });
}

function plain(): ResolvedSurface {
  const sections = [sec('tickets', 'Tickets', { view: 'tickets', icon: 'chat', current: true }), sec('overview', 'Overview', { view: 'overview', icon: 'star' })];
  return view(node('text', { value: 'Hi' }, { key: '1:/' }), { sections, navigation: { items: [one(0), one(1)], leftOut: 0 } });
}

test('a navigation longer than the window scrolls inside the sidebar, the app’s name and App info stay where they are, and the chosen section is brought into view when the page opens and when the choice changes', { skip: SKIP, timeout: 60_000 }, async () => {
  await load(1280, 700);
  await evaluate(`window.__open({ appKey: 'scroll', surface: ${JSON.stringify(channels(4, 1))} })`);
  const [brand0, info0] = await Promise.all([box('.oad-shell-brand'), box('.oad-shell-info')]);
  await evaluate(`window.__open({ appKey: 'scroll', surface: ${JSON.stringify(channels(60, 56))} })`);
  const [brand, info, list, chosen] = await Promise.all([box('.oad-shell-brand'), box('.oad-shell-info'), box('.oad-shell-nav > .oad-shell-sections'), box(row('c56'))]);
  assert.deepEqual([brand.top, info.top, info.bottom], [brand0.top, info0.top, info0.bottom], 'the name and App info keep their places');
  assert.ok(info.bottom <= 700, `App info is in the window (${info.bottom})`);
  assert.ok(chosen.top >= list.top && chosen.bottom <= list.bottom, `the chosen section is in view when the page opens (${chosen.top}..${chosen.bottom} in ${list.top}..${list.bottom})`);
  assert.equal(await evaluate('document.scrollingElement.scrollTop'), 0, 'the page itself did not scroll');
  await evaluate(`window.__push(${JSON.stringify(channels(60, 2))})`);
  const [list2, chosen2] = await Promise.all([box('.oad-shell-nav > .oad-shell-sections'), box(row('c2'))]);
  assert.ok(chosen2.top >= list2.top && chosen2.bottom <= list2.bottom, `the newly chosen section is in view (${chosen2.top}..${chosen2.bottom} in ${list2.top}..${list2.bottom})`);
});

test('a long label is one line cut with an ellipsis, its count stands at the row’s end, and a group’s heading starts where its rows’ content starts', { skip: SKIP, timeout: 60_000 }, async () => {
  await load(1280, 700);
  await evaluate(`window.__open({ appKey: 'label', surface: ${JSON.stringify(channels(4, 1))} })`);
  const cut = await evaluate<{ scroll: number; client: number; height: number; text: string }>(`(() => { const l = window.__S().querySelector('${row('c2')} .oad-shell-label'); return { scroll: l.scrollWidth, client: l.clientWidth, height: l.getBoundingClientRect().height, text: l.closest('button').textContent }; })()`);
  assert.ok(cut.scroll > cut.client, 'the label is cut');
  assert.ok(cut.height < 30, `on one line (${cut.height})`);
  assert.equal(cut.text, 'Design reviews and long discussions about naming things, 120', 'the whole label and the count are the name');
  const [r, badge, short, shortBadge, label] = await Promise.all([box(row('c2')), box(`${row('c2')} .oad-badge`), box(row('c1')), box(`${row('c1')} .oad-badge`), box(`${row('c3')} .oad-shell-label`)]);
  const heading = await evaluate<Box>(`(() => { const range = document.createRange(); range.selectNodeContents(window.__S().querySelector('.oad-shell-group')); return window.__box(range); })()`);
  assert.equal(Math.round(r.right - badge.right), 12, 'the count at the row’s end');
  assert.equal(Math.round(short.right - shortBadge.right), 12, 'also after a short label');
  assert.equal(Math.round(heading.left), Math.round(label.left), 'the heading starts where a row’s label starts');
});

test('on a narrow window an app without groups keeps its sideways bar, and a navigation of groups is one control that opens a panel under it, closed by Escape, a press outside or a choice', { skip: SKIP, timeout: 60_000 }, async () => {
  await load(700, 800);
  await evaluate(`window.__open({ appKey: 'bar', surface: ${JSON.stringify(plain())} })`);
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('.oad-shell-nav > .oad-shell-sections')).flexDirection`), 'row', 'the sideways bar');
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('.oad-shell-menu')).display`), 'none');
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('.oad-shell-fold')).display`), 'none', 'no folding where there is no sidebar');
  await evaluate(`window.__open({ appKey: 'menu', surface: ${JSON.stringify(channels(30, 3))} })`);
  const list = '.oad-shell-nav > .oad-shell-sections';
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('${list}')).display`), 'none', 'the panel is closed');
  const control = await box('.oad-shell-menu');
  assert.ok(control.height >= 44);
  await pressAt(control.left + 20, control.top + control.height / 2);
  await new Promise((r) => setTimeout(r, 250));
  const panel = await box(list);
  assert.ok(panel.top >= control.bottom && panel.top - control.bottom < 12, 'the panel opens under the control');
  assert.ok(panel.bottom <= 800, 'and scrolls inside itself in the window');
  assert.equal(await evaluate(`window.__S().activeElement && window.__S().activeElement.getAttribute('data-key')`), 'c3', 'the focus is on the chosen section');
  const chosen = await box(row('c3'));
  assert.ok(chosen.top >= panel.top && chosen.bottom <= panel.bottom, 'which is in view');
  await key('ArrowDown', 40);
  assert.equal(await evaluate(`window.__S().activeElement.getAttribute('data-key')`), 'c4', 'the arrow keys move in the panel');
  await key('Escape', 27);
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('${list}')).display`), 'none', 'Escape closes it');
  assert.equal(await evaluate(`window.__S().activeElement && window.__S().activeElement.className`), 'oad-shell-menu', 'the focus is back on the control');
  await pressAt(control.left + 20, control.top + control.height / 2);
  await new Promise((r) => setTimeout(r, 250));
  await pressAt(650, 700);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('${list}')).display`), 'none', 'a press outside closes it');
  await pressAt(control.left + 20, control.top + control.height / 2);
  await new Promise((r) => setTimeout(r, 250));
  const pick = await box(row('activity'));
  await pressAt(pick.left + 20, pick.top + pick.height / 2);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('${list}')).display`), 'none', 'a choice closes it');
  assert.deepEqual(await evaluate('window.__chosen'), ['activity']);
});

test('the sidebar folds to a strip of square icons, a letter for a section without one and a mark for a count, the content takes the width, and the fold is remembered when the page is loaded again', { skip: SKIP, timeout: 60_000 }, async () => {
  await load(1280, 800);
  await evaluate('localStorage.clear()');
  await evaluate(`window.__open({ appKey: 'strip', surface: ${JSON.stringify(channels(4, 1))} })`);
  const open = await box('.oad-shell-nav');
  assert.equal(open.width, 220);
  const fold = await box('.oad-shell-fold');
  await pressAt(fold.left + fold.width / 2, fold.top + fold.height / 2);
  await new Promise((r) => setTimeout(r, 450));
  const [nav, main, activity, channel, info] = await Promise.all([box('.oad-shell-nav'), box('.oad-shell-main'), box(row('activity')), box(row('c1')), box('.oad-shell-info')]);
  assert.equal(nav.width, 68, 'a narrow strip');
  assert.equal(main.left, 68, 'the content takes the width that is freed');
  assert.deepEqual([activity.width, activity.height, channel.width, channel.height], [44, 44, 44, 44], 'square press targets');
  assert.deepEqual([info.width, info.height], [44, 44], 'App info stays reachable, as its icon');
  const marks = await evaluate<{ letter: string; mark: string; icon: string; label: number }>(`(() => { const s = window.__S(); const c = s.querySelector('${row('c1')}'); const a = s.querySelector('${row('activity')}'); return { letter: getComputedStyle(c, '::before').display + ' ' + getComputedStyle(c, '::before').width, mark: getComputedStyle(s.querySelector('${row('c2')}'), '::after').display + ' ' + getComputedStyle(s.querySelector('${row('c2')}'), '::after').content, icon: getComputedStyle(a, '::before').content, label: c.querySelector('.oad-shell-label').getBoundingClientRect().width }; })()`);
  assert.equal(marks.letter, 'flex 24px', 'the letter takes the icon’s place');
  assert.match(marks.mark, /^flex (?!none)/, 'a count is a mark on the icon');
  assert.equal(marks.icon, 'none', 'a section with an icon shows its icon');
  assert.ok(marks.label <= 1, 'the label is not drawn, and stays the name');
  // Keyboard focus on a section shows its label beside the strip.
  await evaluate(`window.__S().querySelector('.oad-shell-fold').focus()`);
  await key('Tab', 9);
  const tip = await evaluate<{ text: string; left: number }>(`(() => { const t = window.__S().querySelector('.oad-shell-tip'); return { text: t.hidden ? '' : t.textContent, left: t.getBoundingClientRect().left }; })()`);
  assert.equal(tip.text, 'Activity');
  assert.ok(tip.left >= 68, 'beside the strip');
  // Loaded again: the first frame, before the app's surface arrives, is already folded, without a transition.
  await load(1280, 800);
  await evaluate(`window.__open({ appKey: 'strip', frame: [{ view: 'activity', label: 'Activity', icon: 'notification' }] })`);
  assert.equal((await box('.oad-shell-nav')).width, 68);
  assert.equal(await evaluate(`window.__S().querySelector('.oad-shell').hasAttribute('data-folding')`), false);
  await evaluate(`window.__open({ appKey: 'another', frame: [{ view: 'activity', label: 'Activity', icon: 'notification' }] })`);
  assert.equal((await box('.oad-shell-nav')).width, 220, 'another app is drawn open');
});

test('the change of width takes a moment, and none for a person who asks for reduced motion', { skip: SKIP, timeout: 60_000 }, async () => {
  await load(1280, 800);
  await evaluate('localStorage.clear()');
  await evaluate(`window.__open({ appKey: 'motion', surface: ${JSON.stringify(plain())} })`);
  await evaluate(`window.__S().querySelector('.oad-shell-fold').click()`);
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('.oad-shell-nav')).transitionDuration`), '0.18s');
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, session);
  await evaluate(`window.__S().querySelector('.oad-shell-fold').click()`);
  assert.equal(await evaluate(`getComputedStyle(window.__S().querySelector('.oad-shell-nav')).transitionDuration`), '0s');
  await cdp.send('Emulation.setEmulatedMedia', { features: [] }, session);
});
