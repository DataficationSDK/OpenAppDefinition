/**
 * The browser page of an app with one view and no navigation, in Chrome: the
 * app is drawn as one card, with no bar on top; the card's head shows the
 * view's title as the page's one level 1 heading; the app's name and App info
 * are in one line under the card. The control that is the card keeps its own
 * label as its accessible name. A canvas card fits the window with that line
 * in sight; the head's actions stay beside the title while they fit; figures
 * that do not fit beside the title are a row of their own under it. An app
 * with two views, or with navigation, keeps the bar and the page heading.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { approveInTerminal, runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, OPEN_DIALOGS, SKIP, until } from './chrome.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

function app(views: Record<string, unknown>, id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id,
    version: '1.0.0',
    meta: { name: 'Sketchpad', description: 'A place to draw.', icon: 'edit' },
    uses: { catalogs: { core: CORE } },
    surfaces: { visual: { start: 'home', views, ...extra } },
  };
}

const canvas = { control: 'core:canvas', props: { label: 'Board', scene: [] } };
const opensOther = { control: 'core:button', props: { label: 'Open the other view' }, on: { press: { navigate: 'other' } } };
const text = (value: string): Record<string, unknown> => ({ control: 'core:text', props: { value } });
const stat = (value: string, label: string): Record<string, unknown> => ({ control: 'core:stat', props: { value, label } });

/** Every element of the page, shadow roots included, as an expression's prelude. */
const ALL = `const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const shown = (el) => el !== undefined && el !== null && el.getClientRects().length > 0; const at = (sel) => all.find((b) => b.matches(sel)); const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };`;

/** What the page draws: the bar, the headings, the card and its head, the line under it, and any box inside the card drawn with an edge of its own. */
const PARTS = `(() => {
  ${ALL}
  const nav = at('.oad-shell-nav');
  const foot = at('.oad-shell-foot');
  const card = all.find((b) => b.matches('[data-app-card], .oad-view[data-card="view"]') && shown(b));
  const head = card === undefined ? undefined : card.matches('.oad-view') ? card.querySelector('.oad-surface-title') : card.querySelector('[data-card-heading]');
  const cardBox = card?.getBoundingClientRect();
  const footBox = foot?.getBoundingClientRect();
  const edged = (e) => { const s = getComputedStyle(e); return ['Top', 'Right', 'Bottom', 'Left'].filter((side) => parseFloat(s['border' + side + 'Width']) > 0 && s['border' + side + 'Style'] !== 'none' && !/rgba\\(.*, 0\\)$/.test(s['border' + side + 'Color'])).length >= 3; };
  const inner = card === undefined ? [] : [...card.querySelectorAll('*')].filter((e) => shown(e) && edged(e) && e.getBoundingClientRect().width >= cardBox.width * 0.8 && e.getBoundingClientRect().height >= cardBox.height * 0.4);
  return {
    form: at('.oad-surface')?.getAttribute('data-form') ?? null,
    bar: shown(nav),
    headings: all.filter((b) => b.matches('h1, h2, h3, h4, h5, h6, [role=heading]') && shown(b)).map((b) => [Number(b.getAttribute('aria-level') ?? b.tagName.slice(1)), b.textContent.trim()]),
    card: card === undefined ? null : card.matches('.oad-view') ? 'view' : 'control',
    head: head ? head.textContent.trim() : null,
    secondBorder: inner.map((e) => e.className),
    foot: shown(foot) ? foot.innerText.replace(/\\s+/g, ' ').trim() : null,
    footUnderCard: cardBox && footBox && shown(foot) ? footBox.top >= cardBox.bottom && Math.abs(footBox.left - cardBox.left) < 12 && Math.abs(footBox.right - cardBox.right) < 12 : null,
    footAfterCard: card !== undefined && shown(foot) ? (card.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 : null,
    board: at('.oad-c-canvas-board')?.getAttribute('aria-label') ?? null,
  };
})()`;

interface Named {
  role: string;
  name: string;
  level: number | null;
}

/** What assistive technology is given, in reading order: each node that is not ignored, with its role, its name and a heading's level. */
async function reading(browser: Browser): Promise<Named[]> {
  type Node = { nodeId: string; ignored: boolean; role?: { value: string }; name?: { value: string }; properties?: { name: string; value: { value: unknown } }[]; childIds?: string[]; parentId?: string };
  const { nodes } = (await browser.send('Accessibility.getFullAXTree')) as { nodes: Node[] };
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const out: Named[] = [];
  const visit = (n: Node | undefined): void => {
    if (n === undefined) return;
    if (!n.ignored && n.role !== undefined) {
      const level = n.properties?.find((p) => p.name === 'level')?.value.value;
      out.push({ role: n.role.value, name: String(n.name?.value ?? '').trim(), level: typeof level === 'number' ? level : null });
    }
    for (const id of n.childIds ?? []) visit(byId.get(id));
  };
  visit(nodes.find((n) => n.parentId === undefined));
  return out;
}

/** The named nodes a person moves through, in order, leaving out text and nodes that only hold others. */
function heard(nodes: Named[]): Named[] {
  const quiet = new Set(['StaticText', 'InlineTextBox', 'generic', 'none', 'LineBreak', 'RootWebArea', 'paragraph', 'LabelText', 'Figcaption', 'SvgRoot', 'status']);
  return nodes.filter((n) => !quiet.has(n.role) && n.name !== '');
}

interface Opened {
  browser: Browser;
  parts: Record<string, unknown>;
}

async function open(t: { after(fn: () => void | Promise<void>): void }, definition: Record<string, unknown>, waitFor: string, size: { width: number; height: number } = { width: 1280, height: 900 }): Promise<Opened> {
  const dir = tempDir(t);
  const path = writeApp(dir, definition);
  const data = join(dir, 'data');
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const running = await runApp({ definition: path, data, log: () => {} });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes(waitFor));
  // The typefaces and the painter's measures after them.
  await browser.value('document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 300)))');
  return { browser, parts: (await browser.value(PARTS)) as Record<string, unknown> };
}

async function press(browser: Browser, expression: string): Promise<void> {
  const at = (await browser.value(expression)) as { x: number; y: number };
  for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

test('in Chrome an app of one view whose body is a canvas is one card: no bar on top, the view title in the canvas card\'s head as the one level 1 heading, the label still the canvas\'s name, and the app\'s name and App info under the card', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const { browser, parts } = await open(t, app({ home: { title: 'Whiteboard', body: canvas } }, 'com.example.card-canvas'), 'Whiteboard');
  assert.equal(parts['form'], 'card');
  assert.equal(parts['bar'], false, 'no bar on top');
  assert.equal(parts['card'], 'control');
  assert.equal(parts['head'], 'Whiteboard');
  assert.deepEqual(parts['headings'], [[1, 'Whiteboard']], 'the view title once, as the page\'s heading');
  assert.equal(parts['board'], 'Board');
  assert.deepEqual(parts['secondBorder'], []);
  assert.equal(parts['foot'], 'Sketchpad App info');
  assert.equal(parts['footUnderCard'], true);
  assert.equal(parts['footAfterCard'], true, 'the line comes after the card in reading order');
  const said = heard(await reading(browser));
  assert.deepEqual(said.filter((n) => n.role === 'heading').map((n) => [n.level, n.name]), [[1, 'Whiteboard']]);
  assert.ok(said.some((n) => n.role !== 'heading' && n.name === 'Board'), 'the canvas keeps its own name');
  // The App info button in the line under the card opens App info, as the one in the bar does.
  await press(browser, `(() => { ${ALL} const b = at('.oad-shell-foot .oad-shell-info'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  assert.equal(await until('App info to open', async () => ((await browser.value(OPEN_DIALOGS)) as number) > 0 || null, 10_000), true);
});

test('in Chrome an app of one view whose body is not a card is drawn inside one card headed by the view title, drawn once', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const body = { control: 'core:stack', children: [text('Two and two make four.')] };
  const { browser, parts } = await open(t, app({ home: { title: 'Sums', body } }, 'com.example.card-stack'), 'Two and two');
  assert.equal(parts['bar'], false, 'no bar on top');
  assert.equal(parts['card'], 'view');
  assert.deepEqual(parts['headings'], [[1, 'Sums']], 'the view title once, as the card\'s head');
  assert.equal(parts['foot'], 'Sketchpad App info');
  assert.equal(parts['footUnderCard'], true);
  // The view is not named by its title as well: the title is heard once.
  assert.deepEqual(heard(await reading(browser)).filter((n) => n.name === 'Sums').map((n) => n.role), ['heading']);
});

test('in Chrome a chart, a table, a list, a diagram and a group that are a view\'s whole body are each the app\'s card: the view title is its head and the one heading, its own label stays its name, and nothing in it draws a second edge', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const rows = [
    { name: 'Rain jacket', size: 2 },
    { name: 'Walking boots', size: 3 },
  ];
  const cases: { body: Record<string, unknown>; wait: string; name: string; role: string }[] = [
    { body: { control: 'core:chart', props: { kind: 'bar', label: 'Rain by month', items: [{ m: 'Jan', mm: 78 }, { m: 'Feb', mm: 61 }], category: 'm', series: [{ field: 'mm', label: 'Rain' }] } }, wait: 'Show the data as a table', name: 'Rain by month', role: 'group' },
    { body: { control: 'core:table', props: { label: 'Things to take', items: rows, columns: [{ field: 'name', label: 'Thing' }, { field: 'size', label: 'Size' }] } }, wait: 'Walking boots', name: 'Things to take', role: 'table' },
    { body: { control: 'core:list', props: { label: 'Things to take', items: rows, itemKey: 'name' }, slots: { item: text('=item.name') } }, wait: 'Walking boots', name: 'Things to take', role: 'list' },
    { body: { control: 'core:diagram', props: { label: 'The house wiring', boxes: [{ id: 'a', label: 'Router' }, { id: 'b', label: 'Printer' }], connections: [{ from: 'a', to: 'b' }] } }, wait: 'Printer', name: 'The house wiring', role: 'group' },
    { body: { control: 'core:group', props: { title: 'Before nine' }, children: [text('Drink a glass of water.')] }, wait: 'glass of water', name: 'Before nine', role: 'region' },
  ];
  for (const [i, c] of cases.entries()) {
    const control = String(c.body['control']);
    const { browser, parts } = await open(t, app({ home: { title: 'Packing', body: c.body } }, `com.example.card-${i}`), c.wait);
    assert.equal(parts['bar'], false, `${control}: no bar on top`);
    assert.equal(parts['card'], 'control', `${control}: the control is the card`);
    assert.equal(parts['head'], 'Packing', `${control}: the view title heads the card`);
    assert.deepEqual(parts['headings'], [[1, 'Packing']], `${control}: one heading, the view title, at level 1`);
    assert.deepEqual(parts['secondBorder'], [], `${control}: a second edge inside the card`);
    assert.equal(parts['footUnderCard'], true, `${control}: the line under the card`);
    const said = heard(await reading(browser));
    assert.deepEqual(said.filter((n) => n.role === 'heading').map((n) => [n.level, n.name]), [[1, 'Packing']], `${control}: the headings heard`);
    assert.ok(said.some((n) => n.role === c.role && n.name === c.name), `${control}: its own name is not heard: ${JSON.stringify(said.slice(0, 8))}`);
    for (let k = 1; k < said.length; k++) assert.notEqual(said[k]!.name, said[k - 1]!.name, `${control}: "${said[k]!.name}" is heard twice in a row`);
    await browser.stop();
  }
});

test('in Chrome a control that is the card and whose label says what the view title says is not named by the same words again right after the heading', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const body = { control: 'core:list', props: { label: 'Packing', items: [{ n: 'Boots' }], itemKey: 'n' }, slots: { item: text('=item.n') } };
  const { browser, parts } = await open(t, app({ home: { title: 'Packing', body } }, 'com.example.card-same'), 'Boots');
  assert.deepEqual(parts['headings'], [[1, 'Packing']]);
  const said = heard(await reading(browser));
  assert.deepEqual(said.filter((n) => n.name === 'Packing').map((n) => n.role), ['heading'], 'the words once, as the heading');
});

test('in Chrome a canvas card taller than the window keeps its aspect and fits a 1280 by 900 window with the line under it in sight; a window too short for a useful canvas scrolls instead, and an app under another part of a page keeps the card\'s width', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tall = { control: 'core:canvas', props: { label: 'Board', scene: [], aspect: 0.8 }, slots: { actions: { control: 'core:button', props: { label: 'Clear the board', icon: 'delete', iconOnly: true } } } };
  const { browser } = await open(t, app({ home: { title: 'Whiteboard', body: tall } }, 'com.example.card-tall'), 'Whiteboard');
  const measure = `(() => { ${ALL} return { info: box(at('.oad-shell-foot .oad-shell-info')), frame: box(at('.oad-c-canvas-frame')), card: box(at('[data-app-card]')), foot: box(at('.oad-shell-foot')), scrolls: document.scrollingElement.scrollHeight > innerHeight + 1, height: innerHeight }; })()`;
  type M = { info: { bottom: number }; frame: { width: number; height: number }; card: { left: number; right: number; bottom: number }; foot: { left: number; right: number; top: number }; scrolls: boolean; height: number };
  const m = (await browser.value(measure)) as M;
  assert.equal(m.scrolls, false, 'the page does not scroll');
  assert.ok(m.info.bottom <= m.height, `App info ends at ${m.info.bottom}, below the window's ${m.height}`);
  assert.ok(Math.abs(m.frame.width / m.frame.height - 0.8) < 0.01, `the surface is ${m.frame.width} by ${m.frame.height}`);
  assert.ok(m.frame.width < 768, 'the surface is narrower than its widest, to fit the height');
  assert.ok(m.foot.top >= m.card.bottom && Math.abs(m.foot.left - m.card.left) < 12 && Math.abs(m.foot.right - m.card.right) < 12, 'the line is under the card, at its width');
  // A window too short for a canvas of a useful size: the canvas keeps its smallest width and the page scrolls.
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 400, deviceScaleFactor: 1, mobile: false });
  await browser.value('new Promise((r) => setTimeout(r, 400))');
  const short = (await browser.value(measure)) as M;
  assert.ok(Math.abs(short.frame.width - 288) < 1, `the surface is ${short.frame.width} wide in a short window`);
  assert.equal(short.scrolls, true, 'the page scrolls in a short window');
  // Under another part of a page the app is not the window: the card keeps its own width, whatever the window's height.
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.value(`(() => { const s = document.createElement('div'); s.style.height = '300px'; document.body.prepend(s); window.dispatchEvent(new Event('resize')); return new Promise((r) => setTimeout(r, 400)); })()`);
  const under = (await browser.value(measure)) as M;
  assert.ok(Math.abs(under.frame.width - 768) < 1, `the surface is ${under.frame.width} wide under another part of a page`);
});

test('in Chrome the actions in the head of the app\'s card stay on the title\'s line where they fit, and go under the title, lined up with it, where they do not', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const actions = {
    control: 'core:stack',
    props: { direction: 'horizontal', gap: 'small' },
    children: [
      { control: 'core:stack', props: { direction: 'horizontal', gap: 'small', align: 'center' }, children: [{ control: 'core:text', props: { value: 'Pen size', style: 'caption' } }, { control: 'core:slider', props: { label: 'Pen size', min: 1, max: 12, step: 1, value: 3 } }] },
      { control: 'core:button', props: { label: 'Undo my last stroke', icon: 'undo', iconOnly: true, emphasis: 'low' } },
      { control: 'core:button', props: { label: 'Clear the board', icon: 'delete', iconOnly: true, emphasis: 'low', destructive: true } },
    ],
  };
  const board = { control: 'core:canvas', props: { label: 'Board', scene: [], aspect: 1.6 }, slots: { actions } };
  const { browser } = await open(t, app({ home: { title: 'Whiteboard', body: board } }, 'com.example.card-actions'), 'Whiteboard', { width: 735, height: 900 });
  const where = `(() => { ${ALL} const a = at('[data-app-card] > .oad-c-head > .oad-c-actions'); return { title: box(at('[data-card-heading]')), actions: box(a), wrapped: a.hasAttribute('data-wrapped') }; })()`;
  type W = { title: { left: number; top: number; bottom: number }; actions: { left: number; top: number; bottom: number }; wrapped: boolean };
  const wide = (await browser.value(where)) as W;
  assert.equal(wide.wrapped, false, 'the actions wrap at 735');
  assert.ok(wide.actions.top < wide.title.bottom && wide.actions.bottom > wide.title.top, 'the actions share the title\'s line at 735');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await browser.value('new Promise((r) => setTimeout(r, 400))');
  const narrow = (await browser.value(where)) as W;
  assert.equal(narrow.wrapped, true, 'the actions stay beside the title at 390');
  assert.ok(narrow.actions.top >= narrow.title.bottom - 1, 'the actions are under the title at 390');
  assert.ok(Math.abs(narrow.actions.left - narrow.title.left) <= 1, `the actions start at ${narrow.actions.left}, the title at ${narrow.title.left}`);
});

test('in Chrome figures that do not fit beside the card\'s title are a row of their own under it, in even columns with room above; figures that fit stay beside the title', { skip: SKIP, timeout: 180_000 }, async (t) => {
  const figures = (n: number) => ({ control: 'core:grid', props: { columns: n }, children: [stat('$23,858.50', 'Revenue'), stat('5,597', 'Cups sold'), stat('$4.26', 'Average per cup'), stat('Sat, Mar 28', 'Best day')].slice(0, n) });
  const body = (n: number) => ({ control: 'core:stack', props: { gap: 'large' }, children: [figures(n), text('Sales by week follow.')] });
  const place = `(() => { ${ALL} const s = at('[data-oad-summary]'); return { place: s.getAttribute('data-oad-summary'), title: box(at('.oad-surface-title')), row: box(s), lefts: [...s.children].filter(shown).map((c) => c.getBoundingClientRect().left), width: box(s).width }; })()`;
  type P = { place: string; title: { bottom: number; right: number }; row: { top: number; left: number }; lefts: number[]; width: number };
  const { browser } = await open(t, app({ home: { title: 'Coffee sales in the month of March', body: body(4) } }, 'com.example.card-figures'), 'Sales by week');
  const row = (await browser.value(place)) as P;
  assert.equal(row.place, 'row', 'four figures beside a long title');
  assert.ok(row.row.top - row.title.bottom >= 24, `the row is ${row.row.top - row.title.bottom} px under the title`);
  // The columns are where the figures start: as many as fit in a row, evenly spaced across the card.
  const columns = [...new Set(row.lefts.map((l) => Math.round(l)))].sort((a, b) => a - b);
  assert.ok(columns.length >= 2, `the figures are in ${columns.length} column`);
  const steps = columns.slice(1).map((l, i) => l - columns[i]!);
  for (const s of steps) assert.ok(Math.abs(s - steps[0]!) <= 1.5, `the columns are not even: ${steps.join(', ')}`);
  assert.ok(steps[0]! >= row.width / columns.length - 2, 'the columns spread across the card');
  await browser.stop();
  const { browser: second } = await open(t, app({ home: { title: 'Play', body: body(2) } }, 'com.example.card-band'), 'Sales by week');
  const band = (await second.value(place)) as P;
  assert.equal(band.place, 'band', 'two figures beside a short title stay beside it');
  assert.ok(band.row.left > band.title.right, 'the figures are beside the title');
});

test('in Chrome an app of one view that opens that view again shows its way back, and goes back with it', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const again = { control: 'core:button', props: { label: 'Open the next page', icon: 'forward' }, on: { press: { navigate: 'home', with: { page: '=default(view.page, 1) + 1' } } } };
  const board = { control: 'core:canvas', props: { label: 'Board', scene: [] }, slots: { actions: again } };
  const home = { title: '=`Page ${default(view.page, 1)}`', input: { page: { type: 'integer', description: 'The page shown.', required: false } }, body: board };
  const { browser, parts } = await open(t, app({ home }, 'com.example.card-again'), 'Page 1');
  assert.equal(parts['card'], 'control');
  const back = `(() => { ${ALL} const b = at('.oad-surface-back'); return shown(b) ? (() => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null; })()`;
  assert.equal(await browser.value(back), null, 'no way back on the first page');
  await press(browser, `(() => { ${ALL} const b = all.find((x) => x.matches('button') && x.textContent.includes('Open the next page')); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await browser.waitText('the next page', (s) => s.includes('Page 2'));
  assert.notEqual(await until('the way back', async () => (await browser.value(back)) ?? null, 10_000), null);
  assert.deepEqual(((await browser.value(PARTS)) as Record<string, unknown>)['headings'], [[1, 'Page 2']]);
  await press(browser, back);
  await browser.waitText('the first page again', (s) => s.includes('Page 1'));
});

test('in Chrome an app of two views keeps the bar on top and the page heading, and draws no card and no line under it', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const { parts } = await open(t, app({ home: { title: 'Start', body: opensOther }, other: { title: 'Other', body: canvas } }, 'com.example.card-pages'), 'Open the other view');
  assert.equal(parts['form'], null);
  assert.equal(parts['bar'], true);
  assert.equal(parts['card'], null);
  assert.deepEqual(parts['headings'], [[1, 'Start']]);
  assert.equal(parts['foot'], null);
});

test('in Chrome an app of one view with navigation is drawn as a page with its sections, not as a card', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const { parts } = await open(t, app({ home: { title: 'Start', body: text('Hello there.') } }, 'com.example.card-nav', { navigation: [{ view: 'home', label: 'Start', icon: 'home' }] }), 'Hello there');
  assert.equal(parts['form'], null);
  assert.equal(parts['bar'], true);
  assert.equal(parts['card'], null);
  assert.deepEqual(parts['headings'], [[1, 'Start']]);
  assert.equal(parts['foot'], null);
});
