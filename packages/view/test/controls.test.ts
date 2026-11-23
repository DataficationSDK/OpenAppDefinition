/** Control behaviour (contracts.md section 8) as the 0.2.0 core catalog settles it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, code, def, find, findAll, open, state, testRegistry, top, viewDef, viewName } from './helpers.ts';
import type { Json, ViewNode } from '../src/index.ts';

const display = (n: ViewNode): Record<string, Json> => n.display as Record<string, Json>;

test('number input refuses a number outside min and max; the app\'s own value outside them is a problem', async () => {
  const d = viewDef({ control: 'core:stack', children: [{ control: 'core:numberInput', id: 'n', props: { label: 'N', min: 1, max: 5 } }, { control: 'core:numberInput', id: 'held', props: { label: 'Held', max: 5, value: 9 } }] });
  const { session } = await open(d);
  const k = find(session.current(), 'n').key;
  assert.equal(code(await session.input(k, 'value', 0)), 'action.invalidInput');
  assert.equal(code(await session.event(k, 'change', { value: 6 })), 'action.invalidInput');
  assert.equal(find(session.current(), 'n').props['value'], undefined, 'nothing was written');
  assert.equal(code(await session.input(k, 'value', 5)), 'ok');
  assert.equal(code(await session.input(k, 'value', null)), 'ok', 'clearing is always allowed');
  assert.deepEqual(find(session.current(), 'held').problems.map((p) => p.code), ['max']);
});

test('choice values may be strings, numbers or booleans: the bound value has the picked option\'s type, and 1 and "1" are different options', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:choice', id: 'c', props: { label: 'C', options: [{ value: 1, label: 'One' }, { value: '1', label: 'Text one' }, { value: true, label: 'Yes' }] }, bind: { value: 'state.c' } },
        { control: 'core:multiChoice', id: 'm', props: { label: 'M', options: [{ value: 2, label: 'Two' }, { value: false, label: 'No' }] }, bind: { value: 'state.m' } },
      ],
    },
    { state: { c: { type: 'any', initial: null }, m: { type: 'any[]', initial: [] } } },
  );
  const { app, session } = await open(d);
  const k = (id: string) => find(session.current(), id).key;
  assert.equal(code(await session.input(k('c'), 'value', 1)), 'ok');
  assert.equal(state(app)['c'], 1);
  assert.equal(code(await session.input(k('c'), 'value', '1')), 'ok');
  assert.equal(state(app)['c'], '1');
  assert.equal(code(await session.input(k('c'), 'value', true)), 'ok');
  assert.equal(state(app)['c'], true);
  assert.equal(code(await session.input(k('c'), 'value', 2)), 'action.invalidInput');
  assert.equal(code(await session.input(k('c'), 'value', 'true')), 'action.invalidInput');
  assert.equal(code(await session.input(k('m'), 'value', [2, false])), 'ok');
  assert.deepEqual(state(app)['m'], [2, false]);
  assert.equal(code(await session.input(k('m'), 'value', ['2'])), 'action.invalidInput');
  assert.equal(code(await session.input(k('m'), 'value', [2, 2])), 'action.invalidInput');
  assert.deepEqual(find(session.current(), 'c').problems, []);
});

test('date input: value, min and max take the form the mode sets; a value in another form, or before min or after max, is refused', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:dateInput', id: 'day', props: { label: 'Day' } },
      { control: 'core:dateInput', id: 'at', props: { label: 'At', mode: 'datetime', min: '2026-03-01T00:00:00Z' } },
      { control: 'core:dateInput', id: 'time', props: { label: 'Time', mode: 'time' } },
      { control: 'core:dateInput', id: 'offset', props: { label: 'Offset', mode: 'datetime', value: '2026-03-01T10:00:00+01:00' } },
      { control: 'core:dateInput', id: 'window', props: { label: 'Window', min: '2026-03-01', max: '2026-03-31', value: '2026-02-01' } },
      { control: 'core:dateInput', id: 'hours', props: { label: 'Hours', mode: 'time', min: '09:00', max: '17:00' } },
    ],
  });
  const { session } = await open(d);
  const k = (id: string) => find(session.current(), id).key;
  assert.equal(code(await session.input(k('day'), 'value', '2026-03-01')), 'ok');
  assert.equal(code(await session.input(k('day'), 'value', '2026-02-30')), 'action.invalidInput');
  assert.equal(code(await session.input(k('day'), 'value', '2026-03-01T10:00:00Z')), 'action.invalidInput');
  assert.equal(code(await session.input(k('at'), 'value', '2026-03-02T09:30:00Z')), 'ok');
  assert.equal(code(await session.input(k('at'), 'value', '2026-03-02T09:30Z')), 'action.invalidInput');
  assert.equal(code(await session.input(k('at'), 'value', '2026-03-02T09:30:00+02:00')), 'action.invalidInput', 'datetime values are canonical UTC');
  assert.equal(code(await session.input(k('at'), 'value', '2026-02-02T09:30:00Z')), 'action.invalidInput', 'a value before min is refused');
  assert.equal(find(session.current(), 'at').props['value'], '2026-03-02T09:30:00Z', 'and not written');
  assert.equal(code(await session.input(k('window'), 'value', '2026-04-01')), 'action.invalidInput', 'a value after max is refused');
  assert.equal(code(await session.input(k('window'), 'value', '2026-03-31')), 'ok');
  assert.equal(code(await session.input(k('hours'), 'value', '08:59')), 'action.invalidInput');
  assert.equal(code(await session.input(k('hours'), 'value', '17:00')), 'ok');
  assert.equal(code(await session.input(k('hours'), 'value', null)), 'ok', 'clearing is always allowed');
  assert.equal(code(await session.input(k('time'), 'value', '09:30')), 'ok');
  assert.equal(code(await session.input(k('time'), 'value', '09:30:15')), 'action.invalidInput');
  assert.equal(code(await session.input(k('time'), 'value', '24:00')), 'action.invalidInput');
  assert.deepEqual(find(session.current(), 'offset').problems.map((p) => p.code), ['format']);
  // A value the app itself set outside the range is a problem to show, not something to refuse.
  const fresh = await open(d);
  assert.deepEqual(find(fresh.session.current(), 'window').problems.map((p) => p.code), ['min']);
});

test('a currency format with no currency takes env.currency; with neither the number is shown plainly, in stats, tables and chart series', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:stat', id: 's', props: { label: 'Saved', value: 10, format: 'currency' } },
        { control: 'core:stat', id: 'own', props: { label: 'Own', value: 10, format: 'currency', currency: 'JPY' } },
        { control: 'core:table', id: 't', props: { label: 'T', items: [{ id: 'a', v: 1 }], columns: [{ field: 'v', label: 'V', format: 'currency' }] } },
        { control: 'core:chart', id: 'c', props: { kind: 'bar', label: 'C', items: [{ k: 'a', v: 1 }], category: 'k', series: [{ field: 'v', label: 'V', format: 'currency' }] } },
      ],
    },
  );
  const without = await open(d);
  let t = without.session.current();
  assert.equal(find(t, 's').props['format'], 'plain');
  assert.equal(find(t, 'own').props['currency'], 'JPY');
  assert.equal((find(t, 't').props['columns'] as Record<string, Json>[])[0]!['format'], 'number');
  assert.equal((find(t, 'c').props['series'] as Record<string, Json>[])[0]!['format'], 'plain');
  const withEuro = await open(d, {}, { env: { currency: 'EUR' } });
  t = withEuro.session.current();
  assert.equal(find(t, 's').props['format'], 'currency');
  assert.equal(find(t, 's').props['currency'], 'EUR');
  assert.equal((find(t, 't').props['columns'] as Record<string, Json>[])[0]!['currency'], 'EUR');
  assert.equal(find(t, 'c').props['currency'], 'EUR');
  assert.equal((find(t, 'c').props['series'] as Record<string, Json>[])[0]!['format'], 'currency');
});

test('hidden keeps what the host holds for the node and what is inside it; when discards it', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:group', id: 'g', props: { title: 'Group', hidden: '=state.veiled' }, children: [{ control: 'core:textInput', id: 'inside', props: { label: 'Inside' } }] },
        { control: 'core:textInput', id: 'gone', when: '!state.veiled', props: { label: 'Gone' } },
        { control: 'core:button', id: 'veil', props: { label: 'Veil' }, on: { press: { set: 'state.veiled', to: '=!state.veiled' } } },
      ],
    },
    { state: { veiled: { type: 'boolean', initial: false } } },
  );
  const { session } = await open(d);
  assert.equal(code(await session.input(find(session.current(), 'inside').key, 'value', 'kept')), 'ok');
  assert.equal(code(await session.input(find(session.current(), 'gone').key, 'value', 'lost')), 'ok');
  const insideKey = find(session.current(), 'inside').key;
  assert.equal(code(await session.event(find(session.current(), 'veil').key, 'press', {})), 'ok');
  let t = session.current();
  assert.equal(find(t, 'g').hidden, true);
  assert.deepEqual(find(t, 'g').children, [], 'a hidden node\'s children are not drawn');
  assert.equal(code(await session.input(insideKey, 'value', 'x')), 'action.forbidden', 'and take no requests');
  assert.equal(code(await session.event(find(t, 'veil').key, 'press', {})), 'ok');
  t = session.current();
  assert.equal(find(t, 'inside').props['value'], 'kept');
  assert.equal(find(t, 'gone').props['value'], undefined);
});

test('tabs: panels are counted as drawn, each repeated child is a panel, and a caption is the panel\'s accessible label, otherwise Tab and the position', async () => {
  const d = viewDef(
    {
      control: 'core:tabs',
      id: 'tabs',
      props: { label: 'Tabs' },
      children: [
        { control: 'core:group', props: { title: 'Summary' } },
        { control: 'core:text', each: { in: 'state.days' }, props: { value: '=item' } },
        { control: 'core:form', props: { label: 'Details' } },
        { control: 'core:group', props: { title: '' } },
        { control: 'core:stack', children: [] },
      ],
    },
    { state: { days: { type: 'string[]', initial: ['Mon', 'Tue'] } } },
  );
  const { session } = await open(d);
  assert.deepEqual((display(find(session.current(), 'tabs'))['tabs'] as { label: string }[]).map((x) => x.label), ['Summary', 'Tab 2', 'Tab 3', 'Details', 'Tab 5', 'Tab 6']);
  assert.equal(code(await session.event(find(session.current(), 'tabs').key, 'change', { value: 3 })), 'ok');
});

test('dialog: an unbound dialog stays open after dismiss until the app closes it, and while open the rest of its view is unavailable', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:button', id: 'outside', props: { label: 'Outside' }, on: { press: { set: 'state.n', to: '=state.n + 1' } } },
        {
          control: 'core:dialog',
          id: 'dlg',
          props: { title: 'Sure?', open: '=state.open' },
          on: { dismiss: { set: 'state.dismissed', to: '=state.dismissed + 1' } },
          children: [{ control: 'core:button', id: 'close', props: { label: 'Close' }, on: { press: { set: 'state.open', to: false } } }],
        },
      ],
    },
    { state: { n: { type: 'integer', initial: 0 }, open: { type: 'boolean', initial: true }, dismissed: { type: 'integer', initial: 0 } } },
  );
  const { app, session } = await open(d);
  let t = session.current();
  assert.equal(top(t).modal, find(t, 'dlg').key);
  assert.equal(code(await session.event(find(t, 'outside').key, 'press', {})), 'action.forbidden');
  assert.equal(code(await session.event(find(t, 'dlg').key, 'dismiss', {})), 'ok');
  assert.equal(state(app)['dismissed'], 1);
  t = session.current();
  assert.equal(find(t, 'dlg').props['open'], true, 'not bound: it stays open');
  assert.equal(code(await session.event(find(t, 'close').key, 'press', {})), 'ok', 'what is inside the dialog takes events');
  t = session.current();
  assert.equal(top(t).modal, null);
  assert.equal(code(await session.event(find(t, 'outside').key, 'press', {})), 'ok');
  assert.equal(state(app)['n'], 1);
});

test('form: inputs in slots count toward the innermost form; disabled ones and those of an embedded part view do not', async () => {
  const part = def(
    {
      exports: { views: ['field'] },
      surfaces: { visual: { start: 'field', views: { field: { body: { control: 'core:textInput', id: 'partName', props: { label: 'Part name', required: true } } } } } },
    },
    'com.example.fieldpart',
  );
  const d = def({
    uses: { catalogs: { core: CORE }, definitions: { f: { id: 'com.example.fieldpart', version: '^1.0.0' } } },
    parts: { inner: { definition: 'f' } },
    state: { rows: { type: 'any[]', initial: [{ id: 'r1' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'core:form',
              id: 'form',
              props: { label: 'Form' },
              children: [
                { control: 'core:list', props: { items: '=state.rows' }, slots: { item: { control: 'core:textInput', id: 'rowName', props: { label: 'Row name', required: true } } } },
                { control: 'core:textInput', props: { label: 'Off', required: true, disabled: true } },
                { part: 'inner', view: 'field' },
              ],
            },
          },
        },
      },
    },
  });
  const { session } = await open(d, {}, { registry: testRegistry([part]) });
  const form = find(session.current(), 'form');
  assert.deepEqual(display(form)['invalid'], [find(session.current(), 'rowName').key], 'only the row input in the slot counts');
  assert.equal(code(await session.input(find(session.current(), 'rowName').key, 'value', 'A row')), 'ok');
  assert.equal(display(find(session.current(), 'form'))['valid'], true);
});

test('table: rows can be picked only when the app handles select or binds selected, and such a table is a grid; sorting returns a bound page to 1', async () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, n: 8 - i }));
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:table', id: 'plain', props: { label: 'Plain', items: '=state.items', columns: [{ field: 'n', label: 'N' }] } },
        { control: 'core:table', id: 'bound', props: { label: 'Bound', items: '=state.items', pageSize: 3, columns: [{ field: 'n', label: 'N', sortable: true }] }, bind: { page: 'state.page', selected: 'state.picked' } },
      ],
    },
    { state: { items: { type: 'any[]', initial: items }, page: { type: 'integer', initial: 2 }, picked: { type: 'any[]', initial: [] } } },
  );
  const { app, session } = await open(d);
  const plain = find(session.current(), 'plain');
  assert.equal(plain.accessibility.role, 'table');
  assert.ok(!plain.events.includes('select'));
  assert.equal(display(plain)['selectable'], false);
  assert.equal(code(await session.event(plain.key, 'select', { index: 0 })), 'action.forbidden');
  const bound = find(session.current(), 'bound');
  assert.equal(bound.accessibility.role, 'grid');
  assert.deepEqual(bound.accessibility.alternateRoles, ['grid']);
  assert.equal(code(await session.event(bound.key, 'select', { index: 3 })), 'ok');
  assert.deepEqual(state(app)['picked'], ['r3']);
  assert.equal(code(await session.event(bound.key, 'sort', { field: 'n', direction: 'asc' })), 'ok');
  assert.equal(state(app)['page'], 1, 'a complete table returns to page 1 after sorting');
});

test('table: a partial table without a total offers a next page while the current one is full', async () => {
  const d = viewDef(
    { control: 'core:table', id: 't', props: { label: 'T', items: '=state.items', complete: false, pageSize: 2, page: '=state.page', columns: [{ field: 'id', label: 'Id' }] }, on: { page: { set: 'state.page', to: '=event.page' } } },
    {
      state: { items: { type: 'any[]', initial: [{ id: 'a' }, { id: 'b' }] }, page: { type: 'integer', initial: 1 } },
      actions: { lastPage: { description: 'The app answers with a page that is not full.', steps: [{ set: 'state.items', to: [{ id: 'c' }] }] } },
    },
  );
  const { app, session } = await open(d);
  let t = find(session.current(), 't');
  assert.equal(display(t)['pageCount'], null);
  assert.equal(display(t)['hasNext'], true);
  assert.equal(code(await session.event(t.key, 'page', { page: 3 })), 'action.invalidInput');
  assert.equal(code(await session.event(t.key, 'page', { page: 2 })), 'ok');
  assert.equal(state(app)['page'], 2);
  // The app answers with a page that is not full: there is no next one.
  assert.equal(code(await app.invoke('lastPage', {}, { surface: null })), 'ok');
  await session.settled();
  t = find(session.current(), 't');
  assert.equal(display(t)['hasNext'], false);
  assert.equal(code(await session.event(t.key, 'page', { page: 3 })), 'action.invalidInput');
  assert.equal(code(await session.event(t.key, 'page', { page: 1 })), 'ok');
});

test('link: activate runs the author\'s handler, then a view link opens its view; a failing handler opens nothing', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:link', id: 'go', props: { label: 'Go', view: 'other' }, on: { activate: { set: 'state.followed', to: '=state.followed + 1' } } },
        { control: 'core:link', id: 'stop', props: { label: 'Stop', view: 'other' }, on: { activate: { run: 'refuse' } } },
      ],
    },
    {
      state: { followed: { type: 'integer', initial: 0 } },
      actions: { refuse: { description: 'Refuses.', require: [{ that: 'false', message: 'No.' }], steps: [] } },
    },
    { other: { body: { control: 'core:text', props: { value: 'Other' } } } },
  );
  const { app, session } = await open(d);
  assert.equal(code(await session.event(find(session.current(), 'stop').key, 'activate', {})), 'action.refused');
  assert.equal(viewName(session.current()), 'home');
  assert.equal(code(await session.event(find(session.current(), 'go').key, 'activate', {})), 'ok');
  assert.equal(state(app)['followed'], 1);
  assert.equal(viewName(session.current()), 'other');
});

test('roles the props decide: a decorative image and an icon without a label are none, a warning or danger alert is alert', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:image', id: 'deco', props: { source: 'host-file://x.png', alt: '' } },
      { control: 'core:image', id: 'photo', props: { source: 'host-file://x.png', alt: 'A photo' } },
      { control: 'core:icon', id: 'bare', props: { name: 'star' } },
      { control: 'core:icon', id: 'named', props: { name: 'star', label: 'Favourite' } },
      { control: 'core:alert', id: 'warn', props: { title: 'Careful', tone: 'warning' } },
      { control: 'core:alert', id: 'note', props: { title: 'Saved', tone: 'success' } },
    ],
  });
  const { session } = await open(d);
  const role = (id: string) => find(session.current(), id).accessibility.role;
  assert.deepEqual(['deco', 'photo', 'bare', 'named', 'warn', 'note'].map(role), ['none', 'img', 'none', 'img', 'alert', 'status']);
});

test('each: a failing each.in repeats nothing; a fallback is a complete node that takes nothing from the node it replaces', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:text', id: 'none', each: { in: 'state.empty[1]' }, props: { value: 'x' } },
        {
          control: 'vt:fancy',
          id: 'fancy',
          each: { in: 'state.names', as: 'name' },
          props: { label: '=name', glow: true },
          on: { press: { set: 'state.pressed', to: '=name' } },
          fallback: { control: 'core:button', id: 'fb', props: { label: '=`fallback ${name}`' } },
        },
      ],
    },
    {
      uses: { catalogs: { core: CORE, vt: { id: 'org.openappdefinition.viewtest', version: '^1.0.0' } } },
      state: { empty: { type: 'any[]', initial: [] }, names: { type: 'string[]', initial: ['a', 'b'] }, pressed: { type: 'string?' } },
    },
  );
  const { app, session } = await open(d, { controls: (catalog) => (catalog === 'org.openappdefinition.core' ? 'full' : 'none') });
  const t = session.current();
  assert.equal(findAll(t, (n) => n.id === 'none').length, 0);
  assert.ok(t.diagnostics.some((x) => x.code === 'view.each'));
  const fbs = findAll(t, (n) => n.id === 'fb');
  assert.deepEqual(fbs.map((n) => n.accessibility.label), ['fallback a', 'fallback b'], 'the outer each applies to the fallback');
  assert.deepEqual(fbs.map((n) => n.handled), [[], []], 'no handler is inherited');
  assert.equal(code(await session.event(fbs[0]!.key, 'press', {})), 'ok');
  assert.equal(state(app)['pressed'], null);
});
