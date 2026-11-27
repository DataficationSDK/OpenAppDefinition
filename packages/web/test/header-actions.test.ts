/**
 * A control's actions, a button that shows its icon alone, and one press at
 * a time, as the painter draws them: the actions sit after the title and
 * before the content in a group named for the control; a control without
 * actions is drawn as before; a button whose handler runs takes no second
 * press and shows that it is working only after a short wait.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { Approver, CapabilityProvider, Decision } from '@openappdefinition/runtime';
import { createSession } from '@openappdefinition/view';
import type { Json, ViewNode } from '@openappdefinition/view';
import { Window } from 'happy-dom';
import { createHostRoot, mount, webControls } from '../src/index.ts';
import { WORKING_DELAY_MS } from '../src/controls/actions.ts';
import { alice, registry } from './helpers.ts';
import { node, paint, settle, view, wait } from './paint-helpers.ts';
import type { Painted } from './paint-helpers.ts';

const open: Painted[] = [];
after(async () => {
  for (const p of open) await p.close();
});
function drawn(root: ViewNode): Painted {
  const p = paint(view(root));
  open.push(p);
  return p;
}

const exportButton = (key: string, props: Record<string, Json> = {}): ViewNode => node('button', { label: 'Export', icon: 'download', iconOnly: true, emphasis: 'low', ...props }, { key, events: ['press'], handled: ['press'] });
const withActions = (n: ViewNode, ...actions: ViewNode[]): ViewNode => ({ ...n, slots: { ...n.slots, actions: [{ id: '', nodes: actions }] } });

/** Waits until `check` holds, looking every 10 ms, for at most `limit` ms; returns how long after `since` it first held. */
async function until(check: () => boolean, since: number, limit = 5000): Promise<number> {
  while (!check()) {
    if (Date.now() - since > limit) throw new Error('timed out');
    await wait(10);
  }
  return Date.now() - since;
}

/** Whether `a` comes before `b` in the order of the elements of their common container. */
function before(a: Element, b: Element, within: Element): boolean {
  const all = Array.from(within.querySelectorAll('*'));
  const i = all.indexOf(a);
  const j = all.indexOf(b);
  return i >= 0 && j >= 0 && i < j;
}

const CONTROLS: Record<string, (key: string) => ViewNode> = {
  group: (key) => node('group', { title: 'Figures' }, { key, children: [node('text', { value: 'Inside' }, { key: `${key}/c` })] }),
  chart: (key) => node('chart', { kind: 'bar', label: 'Sales', items: [{ m: 'Jan', v: 3 }], category: 'm', series: [{ field: 'v', label: 'Value' }] }, { key }),
  table: (key) => node('table', { label: 'Rows', items: [{ id: 'a', name: 'A' }], columns: [{ field: 'name', label: 'Name' }] }, { key, display: { rows: [{ id: 'a', index: 0, selected: false, cells: [{ field: 'name', value: 'A', slot: null }] }], count: 1, page: 1, pageCount: 1 } }),
  list: (key) => node('list', { label: 'Rows', items: [{ id: 'a' }] }, { key, slots: { item: [{ id: '"a"', nodes: [node('text', { value: 'A' }, { key: `${key}/i` })] }] }, display: { count: 1 } }),
  canvas: (key) => node('canvas', { label: 'Board', scene: [] }, { key }),
  diagram: (key) => node('diagram', { label: 'Parts', boxes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], connections: [{ from: 'a', to: 'b' }], highlight: [], selected: null }, { key }),
  alert: (key) => node('alert', { title: 'Saved', message: 'It went well.', tone: 'success', dismissible: true }, { key, events: ['dismiss'] }),
};

/** The element that holds the control's content, which the actions come before. */
const CONTENT: Record<string, string> = { group: '.oad-c-group-body', chart: '.oad-c-chart-plot', table: '.oad-c-table-box', list: '.oad-c-list-items', canvas: '.oad-c-canvas-frame, canvas', diagram: '.oad-c-diagram-plot', alert: '[aria-label="Dismiss"]' };
const TITLE: Record<string, string> = { group: '.oad-c-group-title', chart: '.oad-c-chart-name', table: '.oad-c-head-title', list: '.oad-c-head-title', canvas: '.oad-c-head-title', diagram: '.oad-c-diagram-title', alert: '.oad-strong' };

test('each control draws its actions after its title and before its content, in a group named for the control, each action reachable with Tab', () => {
  for (const [name, make] of Object.entries(CONTROLS)) {
    const p = drawn(withActions(make(`/${name}`), exportButton(`/${name}/slots/actions[]`)));
    const el = p.el(`/${name}`);
    const group = el.querySelector('.oad-c-actions') as HTMLElement;
    assert.ok(group, name);
    assert.equal(group.getAttribute('role'), 'group', name);
    const title = el.querySelector(TITLE[name]!) as HTMLElement;
    assert.ok(title, `${name} title`);
    assert.equal(group.getAttribute('aria-label'), `Actions for ${title.textContent!.replace(/^Success: /, '')}`, name);
    const content = el.querySelector(CONTENT[name]!) as HTMLElement;
    assert.ok(content, `${name} content`);
    assert.ok(before(title, group, el), `${name}: the title comes first`);
    assert.ok(before(group, content, el), `${name}: the actions come before the content`);
    const button = p.el(`/${name}/slots/actions[]`);
    assert.equal(button.localName, 'button');
    assert.ok(group.contains(button));
    assert.notEqual(button.getAttribute('tabindex'), '-1');
    // The title (for an alert, the block of its title and message) and the actions are on one line.
    const line = group.parentElement as HTMLElement;
    assert.ok(Array.from(line.children).some((c) => c !== group && c.contains(title)), `${name}: the title and the actions share one line`);
    assert.ok(group.parentElement!.classList.contains('oad-c-headline'), name);
  }
});

test('a chart with actions is named by its title alone, not by the labels of its actions', () => {
  const p = drawn(withActions(CONTROLS['chart']!('/c'), exportButton('/c/slots/actions[]')));
  const el = p.el('/c');
  const name = el.querySelector('.oad-c-chart-name') as HTMLElement;
  assert.equal(el.getAttribute('aria-labelledby'), name.id);
  assert.equal(el.querySelector('.oad-c-chart-plot')!.getAttribute('aria-labelledby'), name.id);
  assert.equal(name.textContent, 'Sales');
});

test('a control without actions is drawn as before, and one whose actions go is drawn as before again', async () => {
  for (const [name, make] of Object.entries(CONTROLS)) {
    const plain = drawn(make(`/${name}`));
    const html = plain.el(`/${name}`).outerHTML.replace(/ id="[^"]*"| aria-(labelledby|describedby)="[^"]*"| for="[^"]*"/g, '');
    assert.equal(plain.el(`/${name}`).querySelector('.oad-c-actions, .oad-c-head, .oad-c-headline, .oad-c-chart-name, .oad-c-alert-text'), null, name);
    const p = drawn(withActions(make(`/${name}`), exportButton(`/${name}/slots/actions[]`)));
    p.session.push(view(make(`/${name}`)));
    await settle();
    assert.equal(p.el(`/${name}`).outerHTML.replace(/ id="[^"]*"| aria-(labelledby|describedby)="[^"]*"| for="[^"]*"/g, ''), html, `${name} after its actions went`);
  }
  // The chart keeps its caption as text and is named by it, as before.
  const c = drawn(CONTROLS['chart']!('/c2'));
  const caption = c.el('/c2').querySelector('figcaption') as HTMLElement;
  assert.equal(caption.textContent, 'Sales');
  assert.equal(caption.children.length, 0);
  assert.equal(c.el('/c2').hasAttribute('aria-labelledby'), false);
});

test('a control without a title draws its actions alone; a table, list or canvas shows its label as the title only when it has actions', () => {
  const untitled = drawn(withActions(node('group', { title: '' }, { key: '/g', children: [] }), exportButton('/g/b')));
  const group = untitled.el('/g').querySelector('.oad-c-actions') as HTMLElement;
  assert.equal(group.hasAttribute('data-alone'), true);
  assert.equal(group.getAttribute('aria-label'), 'Actions');
  const list = drawn(withActions(node('list', { items: [] }, { key: '/l', display: { count: 0 } }), exportButton('/l/b')));
  assert.equal(list.el('/l').querySelector('.oad-c-actions')!.hasAttribute('data-alone'), true);
  assert.equal((list.el('/l').querySelector('.oad-c-head-title') as HTMLElement).hidden, true);
  const titled = drawn(withActions(CONTROLS['table']!('/t'), exportButton('/t/b')));
  assert.equal(titled.el('/t').querySelector('.oad-c-actions')!.hasAttribute('data-alone'), false);
  assert.equal(titled.el('/t').firstElementChild!.className, 'oad-c-head oad-c-headline');
});

test('a button asked to show its icon alone keeps its label as its name and as the tip shown on hover and focus; without an icon it shows its label', () => {
  const p = drawn(node('stack', {}, { key: '/s', children: [exportButton('/a'), node('button', { label: 'Export', iconOnly: true }, { key: '/b', events: ['press'] }), node('button', { label: 'Export', icon: 'nosuchicon', iconOnly: true }, { key: '/c', events: ['press'] })] }));
  const a = p.el('/a');
  assert.equal(a.classList.contains('oad-c-button--icon'), true);
  const tip = a.querySelector('.oad-c-button-tip') as HTMLElement;
  assert.equal(tip.textContent, 'Export');
  assert.equal(a.textContent, 'Export', 'the label is the accessible name');
  assert.equal(a.hasAttribute('aria-label'), false);
  assert.ok(a.querySelector('svg'), 'the icon is drawn');
  for (const key of ['/b', '/c']) {
    const b = p.el(key);
    assert.equal(b.classList.contains('oad-c-button--icon'), false, key);
    assert.equal(b.querySelector('.oad-c-button-tip'), null, key);
    assert.equal(b.querySelector('.oad-visually-hidden'), null, key);
    assert.equal(b.textContent, 'Export');
  }
});

test(`a button whose handler runs takes no second press, shows that it is working only after ${WORKING_DELAY_MS} ms, and is as before when the handler ends`, async () => {
  const p = drawn(node('button', { label: 'Save', icon: 'check' }, { key: '/b', events: ['press'], handled: ['press'] }));
  let release: (() => void) | undefined;
  p.session.reply = () => new Promise((r) => (release = () => r({ ok: true })));
  const b = p.el('/b') as HTMLButtonElement;
  const pressed = Date.now();
  b.click();
  await settle();
  b.click();
  b.click();
  assert.equal(b.hasAttribute('data-working'), false, 'nothing is shown at once');
  assert.equal(b.textContent, 'Save');
  // The working state is first seen once the delay has passed, never sooner.
  const shownAfter = await until(() => b.hasAttribute('data-working'), pressed);
  assert.ok(shownAfter >= WORKING_DELAY_MS - 2, `shown after ${shownAfter} ms`);
  assert.equal(p.session.requests.length, 1, 'one press is sent');
  assert.equal(b.getAttribute('aria-busy'), 'true');
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(b.textContent, 'Save, working');
  assert.equal(b.disabled, false, 'it keeps keyboard focus');
  b.click();
  await settle();
  assert.equal(p.session.requests.length, 1, 'still one');
  release?.();
  await settle();
  assert.equal(b.hasAttribute('data-working'), false);
  assert.equal(b.hasAttribute('aria-busy'), false);
  assert.equal(b.hasAttribute('aria-disabled'), false);
  assert.equal(b.textContent, 'Save');
  // A refusal ends it the same way, and a handler that ends at once shows nothing.
  p.session.reply = () => ({ ok: false, error: { code: 'action.failed', message: 'No.' } });
  const again = Date.now();
  b.click();
  let seen = false;
  await until(() => {
    seen ||= b.hasAttribute('data-working');
    return Date.now() - again > WORKING_DELAY_MS + 100;
  }, again);
  assert.equal(p.session.requests.length, 2);
  assert.equal(seen, false, 'a handler that ends at once shows nothing');
  b.click();
  await settle();
  assert.equal(p.session.requests.length, 3, 'once the handler ended the button takes a press again');
});

test("a form's submit action takes one press at a time and shows that it is working the same way", async () => {
  const p = drawn(node('form', { submitLabel: 'Send' }, { key: '/f', events: ['submit'], handled: ['submit'], display: { valid: true, attempted: false, invalid: [] }, children: [] }));
  let release: (() => void) | undefined;
  p.session.reply = () => new Promise((r) => (release = () => r({ ok: true })));
  const submit = p.el('/f').querySelector('[data-action="submit"]') as HTMLButtonElement;
  const pressed = Date.now();
  submit.click();
  submit.click();
  assert.ok((await until(() => submit.hasAttribute('data-working'), pressed)) >= WORKING_DELAY_MS - 2);
  assert.equal(p.session.requests.length, 1);
  assert.equal(submit.textContent, 'Send, working');
  release?.();
  await settle();
  assert.equal(submit.hasAttribute('data-working'), false);
  assert.equal(submit.textContent, 'Send');
});

test('pressed twice quickly while its action waits on a service, a button runs the action once', async () => {
  const definition = {
    oad: '0.2',
    id: 'com.example.twice',
    version: '1.0.0',
    meta: { name: 'Twice', description: 'Asks a service when a button is pressed.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { svc: { contract: 'core:http', description: 'A service.', config: { origin: 'https://svc.example.com' } } },
    grants: { ask: { capability: 'svc', scopes: ['http.read'], reason: 'Ask the service.' } },
    state: { asked: { type: 'integer', initial: 0, description: 'Answers.' } },
    actions: { ask: { description: 'Asks the service.', steps: [{ call: 'svc.get', with: { path: '/v1/x' } }, { set: 'state.asked', to: '=state.asked + 1' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:button', id: 'ask', props: { label: 'Ask' }, on: { press: { run: 'ask' } } } } } } },
  } as unknown as Definition;
  const reg = registry();
  assert.deepEqual(check(definition, reg).diagnostics, []);
  const waiting: (() => void)[] = [];
  let calls = 0;
  let answerAtOnce = false;
  const provider: CapabilityProvider = {
    id: 'com.example.svc',
    contract: 'org.openappdefinition.core:http',
    version: '0.2.0',
    connect: () => ({
      call: async () => {
        calls++;
        if (!answerAtOnce) await new Promise<void>((r) => waiting.push(r));
        return { status: 200, headers: {}, body: null };
      },
      subscribe: () => () => {},
    }),
  };
  const approver: Approver = { async decide(requests) { const out: Record<string, Decision> = {}; for (const r of requests) out[[...r.part, r.name].join('.')] = {}; return out; } };
  const host = new Host({ registry: reg, providers: [provider], approver, clock: new ManualClock('2026-11-12T09:00:00Z'), random: new SeededRandom(5), storage: new MemoryStorage(), controls: webControls });
  const loaded = await host.load(definition, { principal: alice });
  assert.ok(loaded.ok);
  await loaded.app.open('visual');
  const session = createSession(loaded.app, { controls: webControls });
  await session.settled();
  const w = new Window({ url: 'http://localhost/' });
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const root = createHostRoot(container, { mode: 'light' });
  const mounted = mount(session, root, { onRenderError: () => {} });
  try {
    await settle();
    const button = root.app.querySelector('button.oad-c-button') as HTMLButtonElement;
    assert.ok(button);
    const pressed = Date.now();
    button.click();
    await until(() => waiting.length === 1, pressed);
    button.click();
    await settle();
    // From now on the service answers at once: the first call ends, and so does any call the second press made.
    answerAtOnce = true;
    for (const r of waiting.splice(0)) r();
    await session.settled();
    assert.equal(calls, 1, 'the service is asked once');
    assert.equal(loaded.app.snapshot().state['asked'], 1);
  } finally {
    for (const r of waiting) r();
    mounted.dispose();
    root.dispose();
    await session.dispose();
    await w.happyDOM.close();
  }
});
