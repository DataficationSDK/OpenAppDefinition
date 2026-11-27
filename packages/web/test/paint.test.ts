/** The painter: reconciliation, typing, requests, placeholders, contained failures, modes and dispose. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webControls } from '../src/index.ts';
import type { ControlRenderer, SimplifiedPart } from '../src/index.ts';
import { fire, node, paint, settle, type, view, wait } from './paint-helpers.ts';

const text = (k: string, v: string) => node('text', { value: v }, { key: k });
const stack = (children: ReturnType<typeof node>[]) => view(node('stack', {}, { key: '/', children }));

test('reconciles by key: elements are kept and moved to follow the tree’s order', async () => {
  const p = paint(stack([text('/a', 'A'), text('/b', 'B'), text('/c', 'C')]));
  const [a, b, c] = ['/a', '/b', '/c'].map((k) => p.el(k));
  p.session.push(stack([text('/c', 'C2'), text('/a', 'A'), text('/d', 'D')]));
  await settle();
  const children = Array.from(p.el('/').children);
  assert.deepEqual(children.map((e) => e.textContent), ['C2', 'A', 'D']);
  assert.equal(children[0], c);
  assert.equal(children[1], a);
  assert.equal(b!.isConnected, false);
  await p.close();
});

test('a node whose control changes is drawn anew; one whose control stays is updated in place', async () => {
  const p = paint(stack([text('/x', 'one')]));
  const before = p.el('/x');
  p.session.push(stack([text('/x', 'two')]));
  await settle();
  assert.equal(p.el('/x'), before);
  p.session.push(stack([node('badge', { label: 'now a badge' }, { key: '/x' })]));
  await settle();
  assert.notEqual(p.el('/x'), before);
  assert.equal(before.isConnected, false);
  await p.close();
});

test('focus, caret and typing survive updates; a tree echoing an older value does not overwrite typing', async () => {
  const field = (value: string | null, order: 'first' | 'last') => {
    const f = node('textInput', { label: 'Name', value }, { key: '/f', events: ['change'], writable: { value: 'bound' } });
    const other = text('/o', 'other');
    return stack(order === 'first' ? [f, other] : [other, f]);
  };
  const p = paint(field('', 'last'), { inputDelayMs: 30 });
  let release: (() => void) | undefined;
  p.session.reply = () => new Promise((r) => (release = () => r({ ok: true })));
  const input = p.el('/f').querySelector('input') as HTMLInputElement;
  input.focus();
  type(p.window, input, 'Ada Lovelace');
  input.setSelectionRange(3, 3);
  // The field moves and the tree echoes an older value while typing is waiting: neither disturbs it.
  p.session.push(field('Ad', 'first'));
  await settle();
  assert.equal(p.el('/').firstElementChild, p.el('/f'), 'the field itself was moved');
  assert.equal(p.el('/f').querySelector('input'), input);
  assert.equal(p.root.activeElement(), input);
  assert.equal(input.value, 'Ada Lovelace');
  assert.equal(input.selectionStart, 3);
  await wait(50);
  assert.deepEqual(p.session.requests, [{ kind: 'input', key: '/f', prop: 'value', value: 'Ada Lovelace' }]);
  // Still unanswered: a stale tree is ignored.
  p.session.push(field('Ada', 'last'));
  await settle();
  assert.equal(input.value, 'Ada Lovelace');
  release?.();
  await settle();
  // Answered: the tree’s value is shown again, so an app that rewrites a field is seen.
  p.session.push(field('ADA LOVELACE', 'last'));
  await settle();
  assert.equal(input.value, 'ADA LOVELACE');
  await p.close();
});

test('text is sent at a pace, the last value is never lost, and it goes before any event of the view', async () => {
  const f = node('textInput', { label: 'Name' }, { key: '/f', events: ['change'], writable: { value: 'local' } });
  const b = node('button', { label: 'Go' }, { key: '/b', events: ['press'] });
  const p = paint(stack([f, b]), { inputDelayMs: 1000 });
  const input = p.el('/f').querySelector('input') as HTMLInputElement;
  for (const t of ['A', 'Ad', 'Ada']) type(p.window, input, t);
  (p.el('/b') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(p.session.requests, [
    { kind: 'input', key: '/f', prop: 'value', value: 'Ada' },
    { kind: 'event', key: '/b', name: 'press', payload: {} },
  ]);
  type(p.window, input, 'Ada L');
  fire(p.window, input, 'blur', { bubbles: false });
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/f', prop: 'value', value: 'Ada L' });
  await p.close();
});

test('one value of a field is on its way at a time; the newest waits for the answer', async () => {
  const p = paint(view(node('textInput', { label: 'Name' }, { key: '/f', events: ['change'], writable: { value: 'local' } })), { inputDelayMs: 5 });
  const answers: (() => void)[] = [];
  p.session.reply = () => new Promise((r) => answers.push(() => r({ ok: true })));
  const input = p.el('/f').querySelector('input') as HTMLInputElement;
  type(p.window, input, 'a');
  await wait(20);
  type(p.window, input, 'ab');
  type(p.window, input, 'abc');
  await wait(20);
  assert.equal(p.session.requests.length, 1);
  answers.shift()?.();
  await wait(30);
  assert.deepEqual(p.session.requests.map((c) => c.value), ['a', 'abc']);
  answers.shift()?.();
  await p.close();
});

test('nothing is sent that the tree does not offer: unlisted events, unwritable props, hidden and disabled nodes', async () => {
  const p = paint(stack([
    node('button', { label: 'No events' }, { key: '/a' }),
    node('button', { label: 'Disabled' }, { key: '/b', events: ['press'], disabled: true }),
    node('button', { label: 'Hidden' }, { key: '/c', events: ['press'], hidden: true }),
    node('toggle', { label: 'Fixed' }, { key: '/d' }),
  ]));
  for (const k of ['/a', '/b', '/c']) (p.el(k) as HTMLButtonElement).click();
  const box = p.el('/d').querySelector('input') as HTMLInputElement;
  box.checked = true;
  fire(p.window, box, 'change');
  await settle();
  assert.deepEqual(p.session.requests, []);
  assert.equal(p.el('/c').hidden, true);
  assert.equal((p.el('/b') as HTMLButtonElement).disabled, true);
  await p.close();
});

test('a pending request leaves the control usable; a refusal is shown as text and can be dismissed', async () => {
  const p = paint(view(node('button', { label: 'Save' }, { key: '/b', events: ['press'] })));
  let release: ((v: { ok: false; error: { code: string; message: string } }) => void) | undefined;
  p.session.reply = () => new Promise((r) => (release = r));
  const b = p.el('/b') as HTMLButtonElement;
  b.click();
  await settle();
  assert.equal(b.hasAttribute('data-oad-pending'), true);
  assert.equal(b.disabled, false);
  release?.({ ok: false, error: { code: 'action.forbidden', message: '<img src=x onerror=alert(1)> Not allowed.' } });
  await settle();
  assert.equal(b.hasAttribute('data-oad-pending'), false);
  const message = p.q('.oad-surface-message');
  assert.match(message.textContent ?? '', /<img src=x onerror=alert\(1\)> Not allowed\./);
  assert.equal(p.root.app.querySelectorAll('img').length, 0);
  (message.querySelector('button') as HTMLButtonElement).click();
  assert.equal(p.qa('.oad-surface-message').length, 0);
  await p.close();
});

test('onError receives refusals instead of the view, and a session that throws is a failure, not an exception', async () => {
  const errors: { code: string; message: string }[] = [];
  const p = paint(view(node('button', { label: 'Save' }, { key: '/b', events: ['press'] })), { onError: (e) => errors.push(e) });
  p.session.reply = () => {
    throw new Error('wire broke');
  };
  (p.el('/b') as HTMLButtonElement).click();
  await settle();
  p.session.reply = () => ({ ok: false, error: { code: 'action.failed', message: 'Nope' } });
  (p.el('/b') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(errors, [{ code: 'view.failed', message: 'The request could not be sent.' }, { code: 'action.failed', message: 'Nope' }]);
  assert.equal(p.qa('.oad-surface-message').length, 0);
  await p.close();
});

test('placeholders show the accessible label; replaced and degraded parts are handed to the mounter, not written into the view', async () => {
  const handed: (readonly SimplifiedPart[])[] = [];
  const tree = (degraded: boolean) => stack([
    node('x', {}, { key: '/p', control: null, accessibility: { role: 'note', alternateRoles: [], label: 'Revenue chart', keyboard: [] }, replaced: { requested: 'com.example:chart', by: 'placeholder', note: 'missing' } }),
    node('com.example.other:widget', { label: 'Widget' }, { key: '/w' }),
    node('text', { value: 'Simpler' }, { key: '/r', replaced: degraded ? { requested: 'com.example:fancy', by: 'fallback', note: 'n' } : null, accessibility: { role: 'paragraph', alternateRoles: [], label: 'Fancy text', keyboard: [] } }),
  ]);
  const p = paint(tree(true), { onSimplified: (parts) => handed.push(parts) });
  assert.equal(p.el('/p').getAttribute('role'), 'note');
  assert.match(p.el('/p').textContent ?? '', /Revenue chart/);
  assert.equal(p.el('/p').getAttribute('data-oad-placeholder'), 'placeholder');
  assert.equal(p.el('/w').getAttribute('data-oad-placeholder'), 'missing');
  assert.match(p.el('/w').textContent ?? '', /Widget/);
  assert.equal(p.el('/r').textContent, 'Simpler');
  assert.equal(p.el('/r').getAttribute('data-oad-replaced'), 'fallback');
  // Nothing in the app's view speaks about it.
  assert.doesNotMatch(p.root.app.textContent ?? '', /simpler form|simpler alternative/);
  assert.equal(p.qa('details').length, 0);
  // The same facts go to whoever mounted the painter, once per change.
  assert.equal(handed.length, 1);
  assert.deepEqual(handed[0], [
    { key: '/p', label: 'Revenue chart', note: 'cannot be shown by this host.' },
    { key: '/r', label: 'Fancy text', note: 'is shown with the app’s simpler alternative.' },
  ]);
  assert.deepEqual(p.mounted.simplified, handed[0]);
  p.session.push(tree(true));
  await settle();
  assert.equal(handed.length, 1, 'an unchanged list is not handed over again');
  p.session.push(tree(false));
  await settle();
  assert.equal(handed.length, 2);
  assert.deepEqual(p.mounted.simplified.map((x) => x.key), ['/p']);
  await p.close();
});

test('a renderer that throws is contained to its node, drawn as a placeholder and reported once', async () => {
  const reports: unknown[] = [];
  let calls = 0;
  const boom: ControlRenderer = (ctx) => ({
    element: ctx.e.h('div'),
    update() {
      calls++;
      if (calls >= 2) throw new Error('drawing failed');
    },
  });
  const tree = () => stack([node('com.example:boom', { label: 'Boom' }, { key: '/x' }), text('/ok', 'fine')]);
  const p = paint(tree(), { renderers: { 'com.example:boom': boom }, onRenderError: (e) => reports.push(e) });
  assert.equal(p.el('/x').localName, 'div');
  p.session.push(tree());
  await settle();
  p.session.push(tree());
  await settle();
  assert.equal(p.el('/x').getAttribute('data-oad-placeholder'), 'failed');
  assert.match(p.el('/x').textContent ?? '', /Boom/);
  assert.equal(p.el('/ok').textContent, 'fine');
  assert.equal(reports.length, 1);
  assert.deepEqual(Object.keys(reports[0] as object).sort(), ['control', 'key', 'message']);
  await p.close();
});

test('malformed nodes and repeated keys are contained', async () => {
  const bad = { key: '/bad', control: 'org.openappdefinition.core:text', props: 'nope' } as never;
  const p = paint(stack([bad, text('/dup', 'first'), text('/dup', 'second')]));
  assert.equal(p.qa('[data-oad-placeholder="malformed"]').length, 1);
  assert.equal(p.qa('[data-oad-key="/dup"]').length, 1);
  assert.equal(p.el('/dup').textContent, 'first');
  await p.close();
});

test('the title, the way back, the design tokens and the mode', async () => {
  const p = paint(view(text('/t', 'x'), { title: 'Costs <b>', canGoBack: true }));
  const title = p.q('.oad-surface-title');
  assert.equal(title.localName, 'h1');
  assert.equal(title.textContent, 'Costs <b>');
  const back = p.q<HTMLButtonElement>('.oad-surface-back');
  assert.equal(back.hidden, false);
  back.click();
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'back' }]);
  const surface = p.q('.oad-surface');
  assert.equal(surface.style.getPropertyValue('--oad-color-accent'), '#2a5bd7');
  p.root.setMode('dark');
  await settle();
  assert.deepEqual(p.session.calls.filter((c) => c.kind === 'mode'), [{ kind: 'mode', mode: 'dark' }]);
  p.session.push(view(text('/t', 'x'), { canGoBack: false, title: null, design: { ...view(null).design, mode: 'dark', tokens: { ...view(null).design.tokens, color: { accent: '#8ab0ff' } } } }));
  await settle();
  assert.equal(surface.getAttribute('data-mode'), 'dark');
  assert.equal(surface.style.getPropertyValue('--oad-color-accent'), '#8ab0ff');
  assert.equal(surface.style.getPropertyValue('--oad-color-surface'), '');
  assert.equal(back.hidden, true);
  await p.close();
});

test('dispose removes everything it added and stops listening', async () => {
  const p = paint(view(node('button', { label: 'Go' }, { key: '/b', events: ['press'] })));
  const b = p.el('/b') as HTMLButtonElement;
  assert.equal(p.session.listening, 1);
  const before = p.root.app.childElementCount;
  p.mounted.dispose();
  assert.equal(p.session.listening, 0);
  assert.equal(p.root.app.childElementCount, before - 1);
  assert.equal(p.root.app.querySelectorAll('.oad-surface').length, 0);
  b.click();
  p.session.push(view(null));
  await settle();
  assert.deepEqual(p.session.requests, []);
  p.mounted.dispose();
  await p.close();
});

test('webControls answers full for the 30 core controls and none for anything else', () => {
  const core = ['stack', 'grid', 'group', 'tabs', 'dialog', 'divider', 'text', 'heading', 'image', 'icon', 'badge', 'stat', 'progress', 'alert', 'textInput', 'numberInput', 'dateInput', 'toggle', 'choice', 'multiChoice', 'slider', 'fileInput', 'form', 'button', 'link', 'list', 'table', 'chart', 'canvas', 'diagram'];
  assert.equal(core.length, 30);
  for (const c of core) assert.equal(webControls('org.openappdefinition.core', c), 'full', c);
  assert.equal(webControls('org.openappdefinition.core', 'toString'), 'none');
  assert.equal(webControls('org.openappdefinition.core', 'map'), 'none');
  assert.equal(webControls('com.example.premium-charts', 'breakdownChart'), 'none');
});
