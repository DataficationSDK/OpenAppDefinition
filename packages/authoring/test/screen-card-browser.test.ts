/**
 * An app of one view in the chat's frame, in a real browser: it is one card
 * with no bar above it, the head's actions share the title's line at the
 * frame's usual width, the frame is as tall as the card with its gutter and
 * the strip, and the page around the card is one ground with the app's, in a
 * dark chat and in a light one. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenPage } from '../src/screen-page.ts';
import { FAKE_ADDRESS, framedDocument, until, withChrome } from './screen-browser-host.ts';

const CHROME = process.env['OAD_CHROME'];
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A whiteboard: a canvas whose head holds a pen size, undo and clear. */
function board(): Record<string, unknown> {
  const actions = {
    control: 'core:stack',
    props: { direction: 'horizontal', gap: 'small' },
    children: [
      { control: 'core:stack', props: { direction: 'horizontal', gap: 'small', align: 'center' }, children: [{ control: 'core:text', props: { value: 'Pen size', style: 'caption' } }, { control: 'core:slider', props: { label: 'Pen size', min: 1, max: 12, step: 1, value: 3 } }] },
      { control: 'core:button', props: { label: 'Undo my last stroke', icon: 'undo', iconOnly: true, emphasis: 'low' } },
      { control: 'core:button', props: { label: 'Clear the board', icon: 'delete', iconOnly: true, emphasis: 'low', destructive: true } },
    ],
  };
  return {
    oad: '0.2',
    id: 'com.example.screen-board',
    version: '1.0.0',
    meta: { name: 'Whiteboard', description: 'A board to draw on.', icon: 'edit' },
    uses: { catalogs: { core: CORE } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Whiteboard', body: { control: 'core:canvas', props: { label: 'Board', scene: [], aspect: 1.6 }, slots: { actions } } } } } },
  };
}

const PARTS = `(() => {
  const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document);
  const at = (sel) => all.find((b) => b.matches(sel));
  const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
  const shell = at('.oad-shell');
  const card = at('[data-app-card]');
  const actions = at('[data-app-card] > .oad-c-head > .oad-c-actions');
  return {
    form: shell.getAttribute('data-form'),
    bar: at('.oad-shell-nav').getClientRects().length > 0,
    title: box(at('[data-card-heading]')),
    actions: box(actions),
    wrapped: actions.hasAttribute('data-wrapped'),
    card: box(card),
    region: box(document.querySelector('.oad-screen-app')),
    regionScrolls: document.querySelector('.oad-screen-app').scrollHeight > document.querySelector('.oad-screen-app').clientHeight + 1,
    root: box(document.querySelector('.oad-screen')),
    page: getComputedStyle(document.documentElement).backgroundColor,
    ground: getComputedStyle(shell).backgroundColor,
    mode: shell.getAttribute('data-mode'),
  };
})()`;

type Box = { top: number; bottom: number; left: number; right: number; height: number };
type Parts = { form: string | null; bar: boolean; title: Box; actions: Box; wrapped: boolean; card: Box; region: Box; regionScrolls: boolean; root: Box; page: string; ground: string; mode: string | null };

test('in a real browser an app of one view is one card in the chat\'s frame: no bar, the head\'s actions on the title\'s line, the frame as tall as the card, and the page one ground with the app in a dark chat and a light one', { skip: CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the screen in a real browser' : false, timeout: 180_000 }, async () => {
  const html = framedDocument((await screenPage()).html);
  await withChrome(CHROME!, async (browser) => {
    const host = await browser.open(html, { result: { content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: { oadScreen: 1, app: 'board', definition: board(), version: '1', address: FAKE_ADDRESS } } });
    await host.waitText('Whiteboard', 20_000);
    const settled = async (): Promise<Parts> => {
      let last = '';
      return until('the frame to settle', async () => {
        const now = JSON.stringify(await host.inFrame<Parts>(PARTS));
        const same = now === last;
        last = now;
        await new Promise((r) => setTimeout(r, 300));
        return same ? (JSON.parse(now) as Parts) : null;
      }, 15_000);
    };
    const dark = await settled();
    assert.equal(dark.form, 'card');
    assert.equal(dark.bar, false, 'no bar above the card');
    assert.equal(dark.wrapped, false, 'the actions wrap at 735');
    assert.ok(dark.actions.top < dark.title.bottom && dark.actions.bottom > dark.title.top, 'the actions share the title\'s line');
    // The frame follows the card: the region holds the card and its gutter, and does not scroll.
    assert.equal(dark.regionScrolls, false, 'the region scrolls');
    assert.ok(Math.abs(dark.region.bottom - dark.card.bottom - 12) <= 1, `the card ends at ${dark.card.bottom}, the region at ${dark.region.bottom}`);
    assert.ok(Math.abs((await host.frameHeight()) - dark.root.height) <= 1, 'the frame is as tall as the page');
    assert.equal(dark.mode, 'dark');
    assert.equal(dark.page, dark.ground, 'in a dark chat the page around the card is the app\'s ground');
    await host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
    await until('the light mode', async () => (await host.inFrame<Parts>(PARTS)).mode === 'light' || null, 5000);
    const light = await settled();
    assert.equal(light.page, light.ground, 'in a light chat the page around the card is the app\'s ground');
    assert.notEqual(light.ground, dark.ground);
    await host.teardown();
  });
});
