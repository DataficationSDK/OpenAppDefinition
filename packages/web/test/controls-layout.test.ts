/** Renderers of the layout and content controls, against hand-built nodes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupEmphasis } from '../src/index.ts';
import { node, paint, press, settle, view } from './paint-helpers.ts';

test('stack: children in order, with direction, gap and alignment from fixed words', async () => {
  const a = node('text', { value: 'A' }, { key: '/a' });
  const b = node('text', { value: 'B' }, { key: '/b' });
  const p = paint(view(node('stack', { direction: 'horizontal', gap: 'small', align: 'center' }, { key: '/s', children: [a, b] })));
  const el = p.el('/s');
  assert.equal(el.getAttribute('data-direction'), 'horizontal');
  assert.equal(el.getAttribute('data-gap'), 'small');
  assert.equal(el.getAttribute('data-align'), 'center');
  assert.deepEqual(Array.from(el.children).map((c) => c.textContent), ['A', 'B']);
  p.session.push(view(node('stack', { direction: 'sideways', gap: 'huge' }, { key: '/s', children: [] })));
  await settle();
  assert.equal(el.getAttribute('data-direction'), 'vertical');
  assert.equal(el.getAttribute('data-gap'), 'medium');
  await p.close();
});

test('grid: the intended column count, clamped to the contract range', async () => {
  const p = paint(view(node('grid', { columns: 9 }, { key: '/g', children: [node('text', { value: 'x' })] })));
  assert.equal(p.el('/g').style.getPropertyValue('--oad-grid-columns'), '6');
  p.session.push(view(node('grid', { columns: 3 }, { key: '/g' })));
  await settle();
  assert.equal(p.el('/g').style.getPropertyValue('--oad-grid-columns'), '3');
  await p.close();
});

test('group: a section named by its title, with the description, emphasis and nested heading levels', async () => {
  const inner = node('group', { title: 'Inner' }, { key: '/g/inner' });
  const p = paint(view(node('group', { title: 'Costs', description: 'What it costs.', emphasis: 'high' }, { key: '/g', children: [inner] })));
  const el = p.el('/g');
  assert.equal(el.localName, 'section');
  const heading = el.querySelector('h2') as HTMLElement;
  assert.equal(heading.textContent, 'Costs');
  assert.equal(el.getAttribute('aria-labelledby'), heading.id);
  assert.match(el.textContent ?? '', /What it costs\./);
  assert.equal(el.getAttribute('data-emphasis'), 'high');
  assert.equal(p.el('/g/inner').querySelector('h3')?.textContent, 'Inner');
  p.session.push(view(node('group', {}, { key: '/g' })));
  await settle();
  assert.equal(el.getAttribute('role'), 'group');
  assert.equal(el.getAttribute('aria-labelledby'), null);
  await p.close();
});

test('tabs: the tabs pattern, a click and arrow keys send change with the position', async () => {
  const panel = node('text', { value: 'Panel one' }, { key: '/t/0' });
  const tabsNode = node('tabs', { selected: 0, label: 'Sections' }, {
    key: '/t',
    events: ['change'],
    writable: { selected: 'local' },
    display: { selected: 0, tabs: [{ index: 0, label: 'One' }, { index: 1, label: 'Two' }, { index: 2, label: null }] },
    children: [panel],
  });
  const p = paint(view(tabsNode));
  const list = p.q('[role="tablist"]');
  assert.equal(list.getAttribute('aria-label'), 'Sections');
  const tabs = p.qa<HTMLButtonElement>('[role="tab"]');
  assert.deepEqual(tabs.map((t) => t.textContent), ['One', 'Two', 'Tab 3']);
  assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['true', 'false', 'false']);
  assert.deepEqual(tabs.map((t) => t.getAttribute('tabindex')), ['0', '-1', '-1']);
  const tabpanel = p.q('[role="tabpanel"]');
  assert.equal(tabpanel.getAttribute('aria-labelledby'), tabs[0]!.id);
  assert.equal(tabs[0]!.getAttribute('aria-controls'), tabpanel.id);
  assert.match(tabpanel.textContent ?? '', /Panel one/);
  tabs[1]!.click();
  press(p.window, tabs[0]!, 'End');
  press(p.window, tabs[0]!, 'ArrowRight');
  await settle();
  assert.deepEqual(p.session.requests.map((c) => [c.kind, c.key, c.name, c.payload]), [
    ['event', '/t', 'change', { value: 1 }],
    ['event', '/t', 'change', { value: 2 }],
    ['event', '/t', 'change', { value: 1 }],
  ]);
  await p.close();
});

test('tabs: without the change event the selection is written as a prop', async () => {
  const p = paint(view(node('tabs', {}, { key: '/t', writable: { selected: 'local' }, display: { selected: 0, tabs: [{ index: 0, label: 'A' }, { index: 1, label: 'B' }] } })));
  p.qa<HTMLButtonElement>('[role="tab"]')[1]!.click();
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'input', key: '/t', prop: 'selected', value: 1 }]);
  await p.close();
});

test('dialog: drawn inside the app region, modal there, Escape dismisses, never in the top layer', async () => {
  const content = node('button', { label: 'Inside' }, { key: '/d/0', events: ['press'] });
  const outside = node('button', { label: 'Outside' }, { key: '/out', events: ['press'] });
  const open = (isOpen: boolean, dismissible = true) =>
    view(node('stack', {}, { key: '/', children: [outside, node('dialog', { open: isOpen, title: 'Confirm it', dismissible }, { key: '/d', events: ['dismiss'], writable: { open: 'local' }, display: { open: isOpen }, children: isOpen ? [content] : [] })] }));
  const p = paint(open(true));
  await settle();
  const dialog = p.q('[role="dialog"]');
  assert.equal(dialog.localName, 'div');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(p.root.app.querySelectorAll('dialog').length, 0);
  assert.equal(p.root.layer.childElementCount, 0);
  assert.ok(p.q('.oad-surface-overlays').contains(dialog));
  const title = dialog.querySelector(`#${dialog.getAttribute('aria-labelledby')}`) as HTMLElement;
  assert.equal(title.textContent, 'Confirm it');
  assert.ok(p.q('.oad-surface-main').hasAttribute('inert'));
  assert.equal(p.root.activeElement(), title);
  assert.equal(p.el('/d').hidden, true);
  press(p.window, dialog, 'Escape');
  (dialog.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(p.session.requests.map((c) => [c.key, c.name, c.payload]), [['/d', 'dismiss', {}], ['/d', 'dismiss', {}]]);
  p.session.push(open(true, false));
  await settle();
  assert.equal((dialog.querySelector('button[aria-label="Close"]') as HTMLElement).hidden, true);
  press(p.window, dialog, 'Escape');
  await settle();
  assert.equal(p.session.requests.length, 2);
  p.session.push(open(false));
  await settle();
  assert.equal(p.qa('[role="dialog"]').length, 0);
  assert.equal(p.q('.oad-surface-main').hasAttribute('inert'), false);
  await p.close();
});

test('divider: a separator, named by its label when it has one', async () => {
  const p = paint(view(node('stack', {}, { key: '/', children: [node('divider', {}, { key: '/a' }), node('divider', { label: 'Yesterday' }, { key: '/b' })] })));
  assert.equal(p.el('/a').getAttribute('role'), 'separator');
  assert.equal(p.el('/a').getAttribute('aria-label'), null);
  assert.equal(p.el('/b').getAttribute('aria-label'), 'Yesterday');
  assert.equal(p.el('/b').textContent, 'Yesterday');
  await p.close();
});

test('text and heading: the right elements, styles and levels', async () => {
  const p = paint(view(node('stack', {}, { key: '/', children: [node('text', { value: 'Hello\nthere', style: 'caption' }, { key: '/t' }), node('heading', { value: 'Title', level: 1 }, { key: '/h' })] })));
  assert.equal(p.el('/t').localName, 'p');
  assert.equal(p.el('/t').textContent, 'Hello\nthere');
  assert.equal(p.el('/t').getAttribute('data-style'), 'caption');
  assert.equal(p.el('/h').querySelector('h2')?.textContent, 'Title');
  assert.ok(p.el('/h').querySelector('h2')?.classList.contains('oad-h1'));
  p.session.push(view(node('stack', {}, { key: '/', children: [node('text', { value: 'x', style: 'loud' }, { key: '/t' }), node('heading', { value: 'Sub', level: 3 }, { key: '/h' })] })));
  await settle();
  assert.equal(p.el('/t').getAttribute('data-style'), 'body');
  assert.equal(p.el('/h').querySelector('h4')?.textContent, 'Sub');
  assert.equal(p.el('/h').querySelectorAll('h2, h3').length, 0);
  await p.close();
});

test('image: a web address loads without a referrer; anything else needs the host; a blocked source shows its alternative text', async () => {
  const urls: string[] = [];
  const files = { url: async (uri: string) => (urls.push(uri), uri === 'oad-file:1' ? 'blob:http://localhost/abc' : 'javascript:alert(1)') };
  const p = paint(
    view(node('stack', {}, {
      key: '/',
      children: [
        node('image', { source: 'https://images.example.com/a.png', alt: 'A roof' }, { key: '/web' }),
        node('image', { source: 'oad-file:1', alt: 'A photo' }, { key: '/ref' }),
        node('image', { source: 'oad-file:2', alt: 'Another' }, { key: '/bad' }),
        node('image', { source: null, alt: 'Blocked picture' }, { key: '/blocked', blocked: [{ prop: 'source', path: '', code: 'egress.denied' }] }),
        node('image', { source: 'javascript:alert(1)', alt: 'Script' }, { key: '/js' }),
        node('image', { source: null, alt: '' }, { key: '/deco', blocked: [{ prop: 'source', path: '', code: 'egress.denied' }] }),
      ],
    })),
    { files },
  );
  await settle();
  const web = p.el('/web').querySelector('img') as HTMLImageElement;
  assert.equal(web.getAttribute('src'), 'https://images.example.com/a.png');
  assert.equal(web.getAttribute('referrerpolicy'), 'no-referrer');
  assert.equal(web.getAttribute('alt'), 'A roof');
  assert.equal(p.el('/ref').querySelector('img')?.getAttribute('src'), 'blob:http://localhost/abc');
  // Every source that is not a web address is the host's to resolve; what it answers still passes the address filter.
  assert.deepEqual([...urls].sort(), ['javascript:alert(1)', 'oad-file:1', 'oad-file:2']);
  for (const k of ['/bad', '/blocked']) {
    assert.equal(p.el(k).querySelectorAll('img').length, 0, k);
    const alt = p.el(k).querySelector('[role="img"]') as HTMLElement;
    assert.equal(alt.hidden, false, k);
    assert.ok((alt.getAttribute('aria-label') ?? '').length > 0, k);
  }
  assert.equal(p.el('/blocked').textContent, 'Blocked picture');
  assert.equal(p.el('/js').querySelectorAll('img').length, 0);
  assert.equal((p.el('/deco').querySelector('.oad-c-image-alt') as HTMLElement).hidden, true);
  await p.close();
});

test('icon: a known name draws the fixed SVG; an unknown name draws nothing but keeps the label', async () => {
  const p = paint(view(node('stack', {}, { key: '/', children: [node('icon', { name: 'warning', label: 'Careful' }, { key: '/a' }), node('icon', { name: 'notAThing', label: 'Mystery' }, { key: '/b' }), node('icon', { name: 'add' }, { key: '/c' })] })));
  const svg = p.el('/a').querySelector('svg') as SVGElement;
  assert.equal(svg.getAttribute('role'), 'img');
  assert.equal(svg.getAttribute('aria-label'), 'Careful');
  assert.equal(svg.querySelectorAll('path').length, 1);
  assert.equal(p.el('/b').querySelectorAll('svg').length, 0);
  assert.equal(p.el('/b').getAttribute('role'), 'img');
  assert.equal(p.el('/b').getAttribute('aria-label'), 'Mystery');
  assert.equal(p.el('/c').getAttribute('aria-hidden'), 'true');
  await p.close();
});

test('badge: a note with its tone shown as a class and given in words, never by colour alone', async () => {
  const p = paint(view(node('badge', { label: 'High', tone: 'warning' }, { key: '/b' })));
  const el = p.el('/b');
  assert.equal(el.getAttribute('role'), 'note');
  assert.ok(el.classList.contains('oad-badge--warning'));
  assert.equal(el.textContent, 'High');
  assert.equal(el.getAttribute('aria-description'), 'Warning');
  p.session.push(view(node('badge', { label: 'Plain', tone: 'purple' }, { key: '/b' })));
  await settle();
  assert.equal(el.textContent, 'Plain');
  assert.equal(el.getAttribute('aria-description'), null);
  assert.ok(!el.className.includes('oad-badge--'));
  await p.close();
});

test('stat: formatted with Intl by format and currency, with the trend in words', async () => {
  const p = paint(
    view(node('stack', {}, {
      key: '/',
      children: [
        node('stat', { label: 'Saved', value: 1234.5, format: 'currency', currency: 'EUR', trend: { direction: 'up', label: '+5%', sentiment: 'positive' } }, { key: '/a' }),
        node('stat', { label: 'Share', value: 0.25, format: 'percent' }, { key: '/b' }),
        node('stat', { label: 'Oldest', value: '20 days' }, { key: '/c' }),
      ],
    })),
    { locale: 'en-US' },
  );
  const a = p.el('/a');
  assert.equal(a.getAttribute('role'), 'group');
  assert.equal((p.root.shadow as ShadowRoot).getElementById(a.getAttribute('aria-labelledby') ?? '')?.textContent, 'Saved');
  assert.equal(a.querySelector('.oad-c-stat-value')?.textContent, '€1,234.50');
  assert.match(a.textContent ?? '', /Trend up, good news\./);
  assert.match(a.textContent ?? '', /\+5%/);
  assert.equal(p.el('/b').querySelector('.oad-c-stat-value')?.textContent, '25%');
  assert.equal(p.el('/c').querySelector('.oad-c-stat-value')?.textContent, '20 days');
  await p.close();
});

test('progress: a labelled progress bar, indeterminate without a value', async () => {
  const p = paint(view(node('progress', { label: 'Saved', value: 40, max: 200 }, { key: '/p' })), { locale: 'en-US' });
  const bar = p.el('/p').querySelector('progress') as HTMLElement;
  const label = p.el('/p').querySelector('label') as HTMLLabelElement;
  assert.equal(label.getAttribute('for'), bar.id);
  assert.equal(label.textContent, 'Saved');
  assert.equal(bar.getAttribute('value'), '40');
  assert.equal(bar.getAttribute('max'), '200');
  assert.equal(bar.getAttribute('aria-valuetext'), '40 of 200 (20%)');
  p.session.push(view(node('progress', { label: 'Saved', value: null }, { key: '/p' })));
  await settle();
  assert.equal(bar.hasAttribute('value'), false);
  assert.match(p.el('/p').textContent ?? '', /In progress/);
  await p.close();
});

test('alert: status or alert by tone, a symbol, and dismiss only when allowed', async () => {
  const p = paint(view(node('stack', {}, {
    key: '/',
    children: [
      node('alert', { title: 'Saved', message: 'All good.', tone: 'success' }, { key: '/a', events: ['dismiss'] }),
      node('alert', { title: 'Too late', tone: 'danger', dismissible: true }, { key: '/b', events: ['dismiss'] }),
    ],
  })));
  const a = p.el('/a');
  assert.equal(a.getAttribute('role'), 'status');
  assert.ok(a.querySelector('svg[data-icon="success"]'));
  assert.match(a.textContent ?? '', /Success: Saved/);
  assert.equal((a.querySelector('button') as HTMLElement).hidden, true);
  const b = p.el('/b');
  assert.equal(b.getAttribute('role'), 'alert');
  (b.querySelector('button') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'event', key: '/b', name: 'dismiss', payload: {} }]);
  await p.close();
});

test('group: a card never sits inside a card; the rule is decided in one place', async () => {
  const g = (emphasis: string | undefined, key: string, children: ReturnType<typeof node>[] = []) => node('group', { title: key, ...(emphasis === undefined ? {} : { emphasis }) }, { key, children });
  const deepest = g('high', '/a/b/c');
  const tree = g('high', '/a', [g('medium', '/a/b', [deepest]), g('low', '/a/low', [g('high', '/a/low/card')])]);
  const p = paint(view(node('stack', {}, { key: '/', children: [tree, g('low', '/plain', [g('high', '/plain/card')]), g(undefined, '/section', [g('high', '/section/card')])] })));
  const emphasis = (key: string) => p.el(key).getAttribute('data-emphasis');
  assert.equal(emphasis('/a'), 'high');
  assert.equal(emphasis('/a/b'), 'medium');
  assert.equal(emphasis('/a/b/c'), 'medium', 'asked for a card inside a card, drawn as a section');
  assert.equal(p.el('/a/b/c').getAttribute('data-asked'), 'high');
  assert.equal(emphasis('/a/low'), 'low');
  assert.equal(emphasis('/a/low/card'), 'medium', 'a plain group in between does not make room for a second card');
  assert.equal(emphasis('/plain/card'), 'high', 'a card inside a plain group is the only box');
  assert.equal(emphasis('/section/card'), 'high', 'a card inside a section is the only box');
  // Exactly the cards that are drawn have no drawn card around them.
  for (const card of p.qa('[data-emphasis="high"]')) assert.equal(card.parentElement?.closest('[data-emphasis="high"]'), null);
  await p.close();
  // In a dialog, which is a box of its own, a card is a section as well.
  assert.equal(groupEmphasis('high', [node('dialog', { open: true })]), 'medium');
  assert.equal(groupEmphasis('high', []), 'high');
  assert.equal(groupEmphasis('loud', []), 'medium');
  assert.equal(groupEmphasis('low', [node('group', { emphasis: 'high' })]), 'low');
});
