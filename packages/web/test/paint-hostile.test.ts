/**
 * Hostile trees: markup, script addresses and style injection in every
 * string prop of every core control, in nested values, in display data, in
 * labels, problems and the title. Only text nodes may result, no handler or
 * style attribute may carry them, and no unsafe address may be set.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { safeUrl } from '../src/index.ts';
import { node, paint, settle, view } from './paint-helpers.ts';
import { readJson, repo } from './helpers.ts';

const HOSTILE = [
  '<img src=x onerror=alert(1)>',
  '"><script>alert(1)</script>',
  "'; background: url(https://evil.example/x); x: '",
  'javascript:alert(1)',
  '</style><svg onload=alert(1)>',
  '\u202eevil\u202c',
  'expression(alert(1))',
];
const BAD_URLS = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'https://user:pass@evil.example/', 'vbscript:msgbox(1)', '//evil.example/x', 'file:///etc/passwd'];

interface Field {
  type: unknown;
}
const catalog = readJson(join(repo, 'catalogs/core/core.oadcatalog.json')) as { contracts: Record<string, { kind: string; interface: { props?: Record<string, Field>; events?: Record<string, unknown> } }> };

let n = 0;
const h = (): string => HOSTILE[n++ % HOSTILE.length] as string;

function hostileValue(type: unknown, prop: string): unknown {
  const t = typeof type === 'string' ? type : JSON.stringify(type);
  if (prop === 'url' || prop === 'source') return BAD_URLS[n++ % BAD_URLS.length];
  if (t.includes('ChoiceOption')) return [{ value: h(), label: h(), description: h() }, { value: 'b', label: h() }];
  if (t.includes('TableColumn')) return [{ field: 'a', label: h(), format: h(), currency: h(), sortable: true }, { field: 'c', label: h(), format: 'custom' }];
  if (t.includes('ChartSeries')) return [{ field: 'v', label: h(), color: h() }, { field: 'w', label: h(), color: 'category2' }];
  if (t.includes('Shape')) return [{ kind: 'text', x: 0.5, y: 0.5, text: h(), fill: h() }, { kind: 'image', id: h(), x: 0, y: 0, width: 1, height: 1, source: 'javascript:alert(1)' }, { kind: 'rect', id: h(), x: 0, y: 0, width: 1, height: 1, stroke: "red; background: url(x)" }];
  if (t.includes('DiagramBox')) return [{ id: 'a', label: h(), detail: h(), group: 'g', kind: h() }, { id: h(), label: h(), group: h(), kind: 'store' }, { id: 'b', label: h(), kind: 'person' }];
  if (t.includes('DiagramConnection')) return [{ from: 'a', to: 'b', label: h(), id: h(), style: h(), arrows: h() }, { from: h(), to: 'a', label: h() }];
  if (t.includes('DiagramGroup')) return [{ id: 'g', label: h() }, { id: h(), label: h() }];
  if (t.includes('Trend')) return { direction: h(), label: h(), sentiment: h() };
  if (t.includes('FileRef')) return [{ id: h(), name: h(), mediaType: h(), size: 3, uri: 'javascript:alert(1)' }];
  if (t.includes('SortKey')) return { field: h(), direction: h() };
  if (t.includes('[]') || t.includes('array')) return [{ id: h(), label: h(), a: h(), v: 1, w: 2 }, h()];
  if (t.includes('number') || t.includes('integer')) return 1;
  if (t.includes('boolean')) return true;
  return h();
}

function hostileNode(name: string, i: number): ReturnType<typeof node> {
  const c = catalog.contracts[name]!;
  const props: Record<string, unknown> = {};
  for (const [p, f] of Object.entries(c.interface.props ?? {})) props[p] = hostileValue(f.type, p);
  if (name === 'dialog') props['open'] = true;
  const events = [...Object.keys(c.interface.events ?? {}), 'activate'];
  const display: Record<string, unknown> = {
    tabs: [{ index: 0, label: h() }, { index: 1, label: h() }],
    selected: 0,
    target: name === 'link' ? 'url' : undefined,
    rows: [{ id: h(), index: 0, selected: true, cells: [{ field: 'a', value: h(), slot: null }, { field: 'c', value: h(), slot: h() }] }],
    count: 1,
    page: 1,
    pageCount: 2,
    pageSize: 1,
    attempted: true,
    valid: false,
    invalid: [h()],
    open: true,
  };
  return node(name, props as never, {
    key: `/h${i}/${h()}`,
    events,
    handled: events,
    writable: { value: 'local' },
    accessibility: { role: h(), alternateRoles: [], label: h(), keyboard: [] },
    problems: [{ code: 'error', message: h() }],
    blocked: [{ prop: h(), path: h(), code: h() }],
    degraded: [h()],
    replaced: { requested: h(), by: 'fallback', note: h() },
    display: display as never,
    children: [node('text', { value: h() }, { key: `/h${i}/child` })],
    slots: { item: [{ id: h(), nodes: [node('text', { value: h() }, { key: `/h${i}/item` })] }], cell: [{ id: h(), nodes: [node('badge', { label: h() }, { key: `/h${i}/cell` })] }] },
  });
}

const ALLOWED_SCHEMES = ['https', 'http', 'mailto', 'tel', 'blob'] as const;
const FORBIDDEN_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta', 'base', 'form', 'frame', 'frameset', 'foreignobject', 'use', 'image', 'a:href', 'animate', 'set', 'dialog', 'template', 'slot']);

function inspect(root: Element): string[] {
  const problems: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const tag = el.localName.toLowerCase();
    if (FORBIDDEN_TAGS.has(tag)) problems.push(`element ${tag}`);
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      if (name.startsWith('on')) problems.push(`${tag} has ${name}`);
      if (name === 'style' && /url\s*\(|expression|javascript|;\s*background\s*:/i.test(a.value)) problems.push(`${tag} style ${a.value}`);
      if (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action' || name === 'formaction' || name === 'srcset' || name === 'poster') {
        if (safeUrl(a.value, ALLOWED_SCHEMES) !== a.value) problems.push(`${tag} ${name}=${a.value}`);
      }
      if (name !== 'aria-label' && name !== 'data-oad-key' && name !== 'data-message' && name !== 'data-file' && name !== 'data-cell' && name !== 'data-label' && name !== 'data-field' && name !== 'value' && name !== 'data-id' && /javascript:/i.test(a.value)) problems.push(`${tag} ${name} holds a script address`);
    }
  }
  return problems;
}

test('every string prop of every control, hostile: only text results, and no unsafe address is ever set', async () => {
  const names = Object.entries(catalog.contracts).filter(([, c]) => c.kind === 'control').map(([k]) => k);
  assert.equal(names.length, 30);
  const nodes = names.map((name, i) => hostileNode(name, i));
  const files = { url: (uri: string) => uri, add: async () => [] };
  const p = paint(view(node('stack', {}, { key: '/', children: nodes }), { title: HOSTILE[0] }), { files });
  await settle();
  // Twice more, so updates go the same way as creation.
  for (let k = 0; k < 2; k++) {
    p.session.push(view(node('stack', {}, { key: '/', children: names.map((name, i) => hostileNode(name, i)) }), { title: HOSTILE[1] }));
    await settle();
  }
  const surface = p.q('.oad-surface');
  assert.deepEqual(inspect(surface), []);
  assert.equal(p.qa('[data-oad-placeholder]').length, 0, 'no renderer failed on hostile values');
  const drawn = new Set(p.qa('[data-oad-control]').map((e) => e.getAttribute('data-oad-control')));
  for (const name of names) assert.ok(drawn.has(`org.openappdefinition.core:${name}`), name);
  assert.ok((surface.textContent ?? '').includes('<script>alert(1)</script>'), 'markup is shown as text');
  // Nothing hostile reached the host's own layer, and no top-layer element was opened by the app.
  assert.equal(p.root.layer.childElementCount, 0);
  assert.equal(p.root.app.querySelectorAll('dialog, [popover]').length, 0);
  await p.close();
});

test('addresses: only safeUrl results become href or src, whatever the tree or the host’s file access returns', async () => {
  const urls = ['https://ok.example/a.png', ...BAD_URLS];
  for (const u of urls) {
    const files = { url: () => u };
    const p = paint(view(node('stack', {}, {
      key: '/',
      children: [
        node('image', { source: u, alt: 'x' }, { key: '/img' }),
        node('image', { source: 'oad-file:1', alt: 'x' }, { key: '/ref' }),
        node('link', { label: 'x', url: u }, { key: '/l', events: ['activate'], display: { target: 'url' } }),
      ],
    })), { files });
    await settle();
    assert.deepEqual(inspect(p.q('.oad-surface')), [], u);
    const ok = u === 'https://ok.example/a.png';
    assert.equal(p.el('/img').querySelectorAll('img').length, ok ? 1 : 0, u);
    assert.equal(p.el('/l').querySelectorAll('a[href]').length, ok ? 1 : 0, u);
    await p.close();
  }
});

test('design tokens from a hostile tree cannot inject CSS', async () => {
  const p = paint(view(null, { design: { id: 'x', version: '1', mode: null, tokens: { color: { accent: 'red; background: url(https://evil.example/)', text: '#000000' }, space: { small: -1, medium: 'url(x)' as never, large: 12 }, type: { body: { family: 'x"; } * { background: url(y', size: 16, weight: 400 } }, radius: {}, motion: {} } } }));
  const surface = p.q('.oad-surface');
  assert.equal(surface.style.getPropertyValue('--oad-color-accent'), '');
  assert.equal(surface.style.getPropertyValue('--oad-color-text'), '#000000');
  assert.equal(surface.style.getPropertyValue('--oad-space-large'), '12px');
  assert.equal(surface.style.getPropertyValue('--oad-type-body-family'), '');
  assert.doesNotMatch(surface.getAttribute('style') ?? '', /url\(/);
  await p.close();
});

test('held links: with holdLinks a link that leaves the app holds no address, still says where it leads, and every press only calls the page; without it the link is as before', async () => {
  const tree = () =>
    view(
      node('stack', {}, {
        key: '/',
        children: [
          node('link', { label: 'Away', url: 'https://elsewhere.example/x' }, { key: '/web', events: ['activate'], display: { target: 'url' } }),
          node('link', { label: 'Mail', url: 'mailto:a@elsewhere.example' }, { key: '/mail', events: ['activate'], display: { target: 'url' } }),
          node('link', { label: 'Inside', view: 'other' }, { key: '/view', events: ['activate'], display: { target: 'view' } }),
        ],
      }),
    );
  let held = 0;
  const p = paint(tree(), {
    holdLinks: () => {
      held += 1;
    },
  });
  await settle();
  for (const key of ['/web', '/mail']) {
    const a = p.el(key).querySelector('a') as HTMLAnchorElement;
    assert.equal(a.hasAttribute('href'), false, key);
    assert.equal(a.hasAttribute('target'), false, key);
    assert.equal(a.getAttribute('role'), 'link', key);
    assert.equal(a.getAttribute('tabindex'), '0', key);
    assert.doesNotMatch(a.textContent ?? '', /new tab|leaves the app/, key);
    assert.match(a.textContent ?? '', /, not opened here$/, key);
  }
  assert.match(p.el('/web').textContent ?? '', /Away \(elsewhere\.example\)/);
  assert.match(p.el('/mail').textContent ?? '', /\(email a@elsewhere\.example\)/);
  const a = p.el('/web').querySelector('a') as HTMLAnchorElement;
  const w = p.window;
  const events = [
    new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
    new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true, metaKey: true, shiftKey: true, altKey: true }),
    new w.MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }),
    new w.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
  ] as unknown as Event[];
  for (const e of events) {
    a.dispatchEvent(e);
    assert.equal(e.defaultPrevented, true, e.type);
  }
  assert.equal(held, 4);
  assert.equal(p.session.calls.filter((c) => c.kind === 'event').length, 0, 'a held link sends nothing to the session');
  // A link to a view of the app is not held.
  (p.el('/view').querySelector('a') as HTMLElement).click();
  await settle();
  assert.equal(held, 4);
  assert.ok(p.session.calls.some((c) => c.kind === 'event' && c.key === '/view'), 'a link inside the app still goes to its view');
  await p.close();

  // Without the option, the same link is a real link, as before.
  const plain = paint(tree());
  await settle();
  const real = plain.el('/web').querySelector('a') as HTMLAnchorElement;
  assert.equal(real.getAttribute('href'), 'https://elsewhere.example/x');
  assert.equal(real.getAttribute('target'), '_blank');
  assert.match(real.textContent ?? '', /opens in a new tab and leaves the app/);
  await plain.close();
});
