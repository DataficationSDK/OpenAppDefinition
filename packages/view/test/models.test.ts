import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, find, findAll, open, state, top, viewDef, viewName } from './helpers.ts';
import { TABLE_AUTO_PAGE_SIZE } from '../src/index.ts';
import type { Json, ViewNode } from '../src/index.ts';

const display = (n: ViewNode): Record<string, Json> => n.display as Record<string, Json>;

test('text input: change writes the bound state, then the handler sees the new value', async () => {
  const d = viewDef(
    { control: 'core:textInput', id: 'name', props: { label: 'Name' }, bind: { value: 'state.name' }, on: { change: { set: 'state.echo', to: '=event.value' } } },
    { state: { name: { type: 'string?' }, echo: { type: 'string?' } } },
  );
  const { app, session } = await open(d);
  const n = find(session.current(), 'name');
  assert.equal(code(await session.event(n.key, 'change', { value: 'Ada' })), 'ok');
  assert.equal(state(app)['name'], 'Ada');
  assert.equal(state(app)['echo'], 'Ada');
  // A person's change reported as an input runs the same handler.
  assert.equal(code(await session.input(n.key, 'value', 'Grace')), 'ok');
  assert.equal(state(app)['echo'], 'Grace');
});

test('input problems: required, maxLength, kind, min, max, date format and the author error', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:textInput', id: 'req', props: { label: 'Required', required: true } },
      { control: 'core:textInput', id: 'long', props: { label: 'Long', maxLength: 3, value: 'abcdef' } },
      { control: 'core:textInput', id: 'mail', props: { label: 'Mail', kind: 'email', value: 'not an address' } },
      { control: 'core:textInput', id: 'err', props: { label: 'Err', value: 'x', error: 'Taken already.' } },
      { control: 'core:numberInput', id: 'num', props: { label: 'Num', min: 1, max: 5, value: 9 } },
      { control: 'core:dateInput', id: 'date', props: { label: 'Date', value: '2026-02-30' } },
      { control: 'core:dateInput', id: 'early', props: { label: 'Early', value: '2026-01-01', min: '2026-03-01' } },
      { control: 'core:choice', id: 'pick', props: { label: 'Pick', required: true, options: [{ value: 'a', label: 'A' }] } },
      { control: 'core:fileInput', id: 'file', props: { label: 'File', accept: ['image'], value: [{ id: 'f', name: 'a.pdf', mediaType: 'application/pdf' }] } },
    ],
  });
  const { session } = await open(d);
  const t = session.current();
  const codes = (id: string) => find(t, id).problems.map((p) => p.code);
  assert.deepEqual(codes('req'), ['required']);
  assert.deepEqual(codes('long'), ['maxLength']);
  assert.deepEqual(codes('mail'), ['kind']);
  assert.deepEqual(find(t, 'err').problems, [{ code: 'error', message: 'Taken already.' }]);
  assert.deepEqual(codes('num'), ['max']);
  assert.deepEqual(codes('date'), ['format']);
  assert.deepEqual(codes('early'), ['min']);
  assert.deepEqual(codes('pick'), ['required']);
  assert.deepEqual(codes('file'), ['accept']);
});

test('choice, multi choice and slider refuse values a person could not have picked', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:choice', id: 'c', props: { label: 'C', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] } },
      { control: 'core:multiChoice', id: 'm', props: { label: 'M', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] } },
      { control: 'core:slider', id: 's', props: { label: 'S', min: 0, max: 10 } },
    ],
  });
  const { session } = await open(d);
  const k = (id: string) => find(session.current(), id).key;
  assert.equal(code(await session.event(k('c'), 'change', { value: 'z' })), 'action.invalidInput');
  assert.equal(code(await session.input(k('c'), 'value', 'z')), 'action.invalidInput');
  assert.equal(code(await session.event(k('c'), 'change', { value: 'b' })), 'ok');
  assert.equal(find(session.current(), 'c').props['value'], 'b');
  assert.equal(code(await session.event(k('m'), 'change', { value: ['a', 'a'] })), 'action.invalidInput');
  assert.equal(code(await session.event(k('m'), 'change', { value: ['a', 'b'] })), 'ok');
  assert.deepEqual(find(session.current(), 'm').props['value'], ['a', 'b']);
  assert.equal(code(await session.input(k('s'), 'value', 11)), 'action.invalidInput');
  assert.equal(code(await session.input(k('s'), 'value', 7)), 'ok');
  assert.equal(find(session.current(), 's').props['value'], 7);
});

test('file input: a painter may remove files, but adds only files the host says it issued', async () => {
  const held = { id: 'f1', name: 'a.jpg', mediaType: 'image/jpeg' };
  const fresh = { id: 'f2', name: 'b.jpg', mediaType: 'image/jpeg' };
  const d = viewDef({ control: 'core:fileInput', id: 'f', props: { label: 'Photos', multiple: true, value: [held] } });
  const strict = await open(d);
  const key = find(strict.session.current(), 'f').key;
  assert.equal(code(await strict.session.event(key, 'change', { value: [held, fresh] })), 'action.invalidInput');
  assert.equal(code(await strict.session.event(key, 'change', { value: [] })), 'ok');
  const issued = new Set(['f2']);
  const host = await open(d, { acceptFiles: (files) => files.every((f) => issued.has(f.id)) });
  const key2 = find(host.session.current(), 'f').key;
  assert.equal(code(await host.session.event(key2, 'change', { value: [held, fresh] })), 'ok');
  assert.equal((find(host.session.current(), 'f').props['value'] as unknown[]).length, 2);
  assert.equal(code(await host.session.event(key2, 'change', { value: [{ ...fresh, id: 'forged' }] })), 'action.invalidInput');
});

test('tabs: only the selected panel is shown, every panel has a caption, and change moves between them', async () => {
  const d = viewDef(
    {
      control: 'core:tabs',
      id: 'tabs',
      props: { label: 'Sections' },
      on: { change: { set: 'state.last', to: '=event.value' } },
      children: [
        { control: 'core:group', props: { title: 'First' }, children: [{ control: 'core:text', id: 'one', props: { value: '1' } }] },
        { control: 'core:group', props: { title: 'Second' }, children: [{ control: 'core:text', id: 'two', props: { value: '2' } }] },
        { control: 'core:group', when: 'false', props: { title: 'Never' } },
      ],
    },
    { state: { last: { type: 'integer?' } } },
  );
  const { app, session } = await open(d);
  const tabs = find(session.current(), 'tabs');
  assert.deepEqual(display(tabs), { selected: 0, tabs: [{ index: 0, label: 'First' }, { index: 1, label: 'Second' }] });
  assert.equal(tabs.children.length, 1);
  assert.ok(find(session.current(), 'one'));
  assert.equal(code(await session.event(tabs.key, 'change', { value: 2 })), 'action.invalidInput', 'a panel left out by when does not count');
  assert.equal(code(await session.event(tabs.key, 'change', { value: 1 })), 'ok');
  assert.equal(state(app)['last'], 1);
  assert.ok(find(session.current(), 'two'));
  assert.throws(() => find(session.current(), 'one'));
});

test('tabs and dialogs inside a form: a panel not selected and a closed dialog keep what was typed in them, take no requests, and their inputs count toward the form', async () => {
  const d = viewDef(
    {
      control: 'core:form',
      id: 'f',
      props: { label: 'Signup', submitLabel: 'Send' },
      bind: { valid: 'state.valid' },
      on: { submit: { set: 'state.sent', to: true } },
      children: [
        {
          control: 'core:tabs',
          id: 'tabs',
          children: [
            { control: 'core:group', props: { title: 'You' }, children: [{ control: 'core:textInput', id: 'name', props: { label: 'Name' } }] },
            { control: 'core:group', props: { title: 'Address' }, children: [{ control: 'core:textInput', id: 'street', props: { label: 'Street', required: true }, bind: { value: 'state.street' } }] },
          ],
        },
        { control: 'core:button', id: 'showMore', props: { label: 'More' }, on: { press: { set: 'state.more', to: true } } },
        {
          control: 'core:dialog',
          id: 'more',
          props: { title: 'More', open: '=state.more' },
          children: [
            { control: 'core:textInput', id: 'code', props: { label: 'Code', required: true } },
            { control: 'core:button', id: 'done', props: { label: 'Done' }, on: { press: { set: 'state.more', to: false } } },
          ],
        },
      ],
    },
    { state: { valid: { type: 'boolean?' }, sent: { type: 'boolean', initial: false }, street: { type: 'string?' }, more: { type: 'boolean', initial: false } } },
  );
  const { app, session } = await open(d);
  const form = (): ViewNode => find(session.current(), 'f');
  assert.equal(code(await session.input(find(session.current(), 'name').key, 'value', 'Ada')), 'ok');
  await session.settled();
  // The street on the second panel and the code in the closed dialog are required and empty: the form is not valid.
  assert.equal(display(form())['valid'], false);
  assert.equal(state(app)['valid'], false);
  assert.equal(code(await session.event(form().key, 'submit', {})), 'action.invalidInput', 'submit is refused while a panel not shown holds a problem');
  assert.equal(state(app)['sent'], false);
  // Nodes of a panel not selected are not in the tree and take no requests.
  const streetKey = find(session.current(), 'f').key.replace(/body$/, 'body/children/0/children/1/children/0');
  assert.equal(code(await session.input(streetKey, 'value', 'Main St')), 'action.forbidden');
  // Switching tabs keeps what was typed on the panel left.
  assert.equal(code(await session.event(find(session.current(), 'tabs').key, 'change', { value: 1 })), 'ok');
  assert.throws(() => find(session.current(), 'name'));
  assert.equal(code(await session.input(find(session.current(), 'street').key, 'value', 'Main St')), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'tabs').key, 'change', { value: 0 })), 'ok');
  assert.equal(find(session.current(), 'name').props['value'], 'Ada', 'what was typed on a panel switched away is kept');
  assert.equal(display(form())['valid'], false, 'the closed dialog still holds a problem');
  // Open the dialog, fill it in, close it: what was typed stays, and the form becomes valid.
  assert.equal(code(await session.event(find(session.current(), 'showMore').key, 'press', {})), 'ok');
  assert.equal(code(await session.input(find(session.current(), 'code').key, 'value', 'X1')), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'done').key, 'press', {})), 'ok');
  assert.throws(() => find(session.current(), 'code'), 'a closed dialog shows no contents');
  await session.settled();
  assert.equal(display(form())['valid'], true);
  assert.equal(state(app)['valid'], true);
  assert.equal(code(await session.event(form().key, 'submit', {})), 'ok');
  assert.equal(state(app)['sent'], true);
  assert.equal(code(await session.event(find(session.current(), 'showMore').key, 'press', {})), 'ok');
  assert.equal(find(session.current(), 'code').props['value'], 'X1', 'what was typed in the dialog is kept while it was closed');
});

test('dialog: closed dialogs show no contents; dismiss writes open false and runs the handler; only the app opens one', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:dialog', id: 'dlg', props: { title: 'Sure?' }, bind: { open: 'state.open' }, on: { dismiss: { set: 'state.dismissed', to: true } }, children: [{ control: 'core:text', id: 'inside', props: { value: 'Body' } }] },
        { control: 'core:dialog', id: 'stuck', props: { title: 'Must choose', open: '=state.dismissed', dismissible: false }, children: [] },
      ],
    },
    { state: { open: { type: 'boolean', initial: false }, dismissed: { type: 'boolean', initial: false } } },
  );
  const { app, session } = await open(d);
  assert.equal(find(session.current(), 'dlg').children.length, 0);
  assert.equal(code(await session.event(find(session.current(), 'dlg').key, 'dismiss', {})), 'action.forbidden', 'a closed dialog cannot be dismissed');
  assert.equal(code(await session.input(find(session.current(), 'dlg').key, 'open', true)), 'action.invalidInput');
  assert.equal(state(app)['open'], false);
  // Open it the way the app would: through state.
  const ok = await app.write('/surfaces/visual/views/home/body/children/0/bind/open', true, { surface: 'visual' });
  assert.equal(ok.ok, true);
  await session.settled();
  assert.ok(find(session.current(), 'inside'));
  assert.equal(code(await session.input(find(session.current(), 'dlg').key, 'open', false)), 'ok', 'closing by input is a dismiss');
  assert.equal(state(app)['open'], false);
  assert.equal(state(app)['dismissed'], true);
  assert.equal(code(await session.event(find(session.current(), 'stuck').key, 'dismiss', {})), 'action.forbidden');
});

test('alert: dismiss is refused unless the alert is dismissible', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:alert', id: 'a', props: { title: 'Fixed' } },
        { control: 'core:alert', id: 'b', when: 'state.problem != null', props: { title: 'Problem', dismissible: true }, on: { dismiss: { set: 'state.problem', to: null } } },
      ],
    },
    { state: { problem: { type: 'string?', initial: 'x' } } },
  );
  const { app, session } = await open(d);
  assert.equal(code(await session.event(find(session.current(), 'a').key, 'dismiss', {})), 'action.forbidden');
  assert.equal(code(await session.event(find(session.current(), 'b').key, 'dismiss', {})), 'ok');
  assert.equal(state(app)['problem'], null);
  assert.throws(() => find(session.current(), 'b'));
});

test('form: valid is computed from the inputs inside, written once per change, and submit runs only when valid', async () => {
  const d = viewDef(
    {
      control: 'core:form',
      id: 'form',
      props: { label: 'Goal', submitLabel: 'Save' },
      bind: { valid: 'state.valid' },
      on: { submit: { set: 'state.saved', to: '=state.amount' } },
      children: [
        { control: 'core:numberInput', id: 'amount', props: { label: 'Amount', min: 1, required: true }, bind: { value: 'state.amount' } },
        { control: 'core:textInput', id: 'hidden', props: { label: 'Ignored', required: true, hidden: true } },
        { control: 'core:form', id: 'inner', props: { label: 'Inner' }, children: [{ control: 'core:textInput', id: 'innerReq', props: { label: 'Inner name', required: true } }] },
      ],
    },
    { state: { amount: { type: 'number?' }, valid: { type: 'boolean', initial: true }, saved: { type: 'number?' } } },
  );
  const { app, host, session } = await open(d);
  const form = () => find(session.current(), 'form');
  assert.equal(display(form())['valid'], false, 'the missing amount makes it invalid; the hidden input and the nested form do not count');
  assert.deepEqual(display(form())['invalid'], [find(session.current(), 'amount').key]);
  assert.equal(state(app)['valid'], false, 'the output is written through its binding');
  assert.equal(code(await session.event(form().key, 'submit', {})), 'action.invalidInput');
  assert.equal(display(form())['attempted'], true);
  assert.equal(state(app)['saved'], null);
  assert.equal(code(await session.event(find(session.current(), 'amount').key, 'change', { value: 0 })), 'action.invalidInput', 'a number below min is refused, not written');
  assert.deepEqual(find(session.current(), 'amount').problems.map((p) => p.code), ['required']);
  assert.equal(code(await session.event(find(session.current(), 'amount').key, 'change', { value: 3 })), 'ok');
  await session.settled();
  assert.equal(display(form())['valid'], true);
  assert.equal(state(app)['valid'], true);
  assert.equal(code(await session.event(form().key, 'submit', {})), 'ok');
  assert.equal(state(app)['saved'], 3);
  assert.equal(code(await session.event(form().key, 'cancel', {})), 'action.forbidden', 'no cancel action without cancelLabel');
  // No update loop: settling again writes nothing more.
  const records = () => host.audit.query({ kind: 'state' }).filter((r) => (r.data as Record<string, unknown>)['bind'] === '/surfaces/visual/views/home/body/bind/valid');
  const writes = () => records().reduce((n, r) => n + (r.count ?? 1), 0);
  const before = writes();
  await session.settled();
  await session.settled();
  assert.equal(writes(), before);
  assert.equal(before, 2, 'two writes of the output (false, then true)');
  assert.equal(records().length, 1, 'the writes of one binding within a minute are one record with a count');
});

test('link: a view link navigates, an unsafe address is dropped, and only http, https, mailto and tel reach the tree', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:link', id: 'go', props: { label: 'Details', view: 'details', input: { id: 'r1' } } },
        { control: 'core:link', id: 'js', props: { label: 'Script', url: 'javascript:alert(1)' } },
        { control: 'core:link', id: 'sp', props: { label: 'Spaced', url: ' https://example.com' } },
        { control: 'core:link', id: 'web', props: { label: 'Web', url: 'https://example.com/a?b=c' } },
        { control: 'core:link', id: 'mail', props: { label: 'Mail', url: 'mailto:someone@example.com' } },
        { control: 'core:link', id: 'nowhere', props: { label: 'Nowhere', view: 'missing' } },
      ],
    },
    {},
    { details: { title: '=`Request ${view.id}`', input: { id: { type: 'string', description: 'Which request.' } }, body: { control: 'core:text', props: { value: '=view.id' } } } },
  );
  const { session } = await open(d);
  const t = session.current();
  assert.ok(!('url' in find(t, 'js').props));
  assert.ok(!('url' in find(t, 'sp').props));
  assert.equal(find(t, 'web').props['url'], 'https://example.com/a?b=c');
  assert.equal(find(t, 'mail').props['url'], 'mailto:someone@example.com');
  assert.ok(!('view' in find(t, 'nowhere').props));
  assert.ok(!JSON.stringify(t).includes('javascript:'));
  assert.equal(t.diagnostics.filter((x) => x.code === 'view.link').length, 3);
  assert.deepEqual(find(t, 'go').events, ['activate']);
  assert.equal(code(await session.event(find(t, 'js').key, 'activate', {})), 'action.forbidden');
  assert.equal(code(await session.event(find(t, 'web').key, 'activate', {})), 'ok');
  assert.equal(viewName(session.current()), 'home', 'an outside address is left to the painter');
  assert.equal(code(await session.event(find(t, 'go').key, 'activate', {})), 'ok');
  assert.equal(viewName(session.current()), 'details');
  assert.equal(top(session.current()).title, 'Request r1');
  assert.equal(session.current().canGoBack, true);
});

test('list: one item instance per element, keyed by itemKey, and select derives the item from the position', async () => {
  const d = viewDef(
    {
      control: 'core:list',
      id: 'list',
      props: { label: 'Tasks', items: '=state.tasks', itemKey: 'id' },
      on: { select: { set: 'state.picked', to: '=[event.item.id, event.index]' } },
      slots: { item: { control: 'core:toggle', props: { label: '=item.label', value: '=item.done' }, on: { change: { set: 'state.toggled', to: '=[item.id, index, event.value]' } } } },
    },
    {
      state: {
        tasks: { type: 'any[]', initial: [{ id: 't1', label: 'One', done: false, private: 'kept back' }, { id: 't2', label: 'Two', done: true }] },
        picked: { type: 'any' },
        toggled: { type: 'any' },
      },
    },
  );
  const { app, session } = await open(d);
  const list = find(session.current(), 'list');
  assert.deepEqual(list.slots['item']!.map((i) => i.id), ['"t1"', '"t2"']);
  assert.ok(!('items' in list.props), 'the raw items stay with the presenter');
  assert.ok(!JSON.stringify(session.current()).includes('kept back'));
  const second = list.slots['item']![1]!.nodes[0]!;
  assert.equal(second.key, '1:/surfaces/visual/views/home/body/slots/item["t2"]');
  assert.equal(code(await session.event(second.key, 'change', { value: false })), 'ok');
  assert.deepEqual(state(app)['toggled'], ['t2', 1, false], 'a slot handler runs with the slot variables the presenter recorded');
  assert.equal(code(await session.event(list.key, 'select', { index: 0 })), 'ok');
  assert.deepEqual(state(app)['picked'], ['t1', 0]);
  assert.equal(code(await session.event(list.key, 'select', { index: 0, item: { id: 'forged' } })), 'ok', 'an item sent by a painter is ignored');
  assert.deepEqual(state(app)['picked'], ['t1', 0]);
  assert.equal(code(await session.event(list.key, 'select', { index: 9 })), 'action.invalidInput');
  assert.equal(code(await session.event(list.key, 'select', {})), 'action.invalidInput');
});

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `Name ${String.fromCharCode(97 + ((i * 7) % 26))}`, amount: (i * 37) % 100, status: i % 2 === 0 ? 'open' : 'done' }));

test('table: a complete table sorts and pages itself; cell instances exist only for custom columns of shown rows', async () => {
  const d = viewDef(
    {
      control: 'core:table',
      id: 'tbl',
      props: {
        label: 'Rows',
        items: '=state.rows',
        pageSize: 5,
        columns: [
          { field: 'name', label: 'Name', sortable: true },
          { field: 'amount', label: 'Amount', format: 'number', sortable: true },
          { field: 'status', label: 'Status', format: 'custom' },
        ],
      },
      on: { sort: { set: 'state.sorted', to: '=event.field' }, page: { set: 'state.page', to: '=event.page' } },
      slots: { cell: { control: 'core:badge', props: { label: '=`${value}:${item.id}:${column.field}:${index}`' } } },
    },
    { state: { rows: { type: 'any[]', initial: rows(12) }, sorted: { type: 'string?' }, page: { type: 'integer?' } } },
  );
  const { app, session } = await open(d);
  let tbl = find(session.current(), 'tbl');
  assert.equal(display(tbl)['pageCount'], 3);
  assert.equal((display(tbl)['rows'] as unknown[]).length, 5);
  assert.equal(tbl.slots['cell']!.length, 5, 'one cell instance per shown row for the one custom column');
  assert.equal(tbl.slots['cell']![0]!.nodes[0]!.accessibility.label, 'open:r0:status:0');
  assert.equal(code(await session.event(tbl.key, 'sort', { field: 'status', direction: 'asc' })), 'action.invalidInput', 'the column is not sortable');
  assert.equal(code(await session.event(tbl.key, 'sort', { field: 'amount', direction: 'desc' })), 'ok');
  assert.equal(state(app)['sorted'], 'amount');
  tbl = find(session.current(), 'tbl');
  const amounts = (display(tbl)['rows'] as { cells: { value: Json }[] }[]).map((r) => r.cells[1]!.value);
  assert.deepEqual(amounts, [...amounts].sort((a, b) => (b as number) - (a as number)));
  assert.equal(amounts[0], Math.max(...rows(12).map((r) => r.amount)));
  assert.equal(code(await session.event(tbl.key, 'page', { page: 4 })), 'action.invalidInput');
  assert.equal(code(await session.event(tbl.key, 'page', { page: 3 })), 'ok');
  assert.equal(state(app)['page'], 3);
  tbl = find(session.current(), 'tbl');
  assert.equal(display(tbl)['page'], 3);
  assert.equal((display(tbl)['rows'] as unknown[]).length, 2);
  assert.equal(tbl.props['page'], 3);
  assert.deepEqual(tbl.writable, { sort: 'local', page: 'local' }, 'the selection changes only through select');
});

test('table sorting: text without regard to case, numbers by size before text, missing and null values last, ties in the order given, both directions', async () => {
  const items = [{ id: 1, n: 'b' }, { id: 2, n: 'A' }, { id: 3, n: null }, { id: 4 }, { id: 5, n: 'a' }, { id: 6, n: 'B' }, { id: 7, n: 10 }, { id: 8, n: 9 }];
  const d = viewDef({ control: 'core:table', id: 't', props: { label: 'T', items, columns: [{ field: 'id', label: 'Id' }, { field: 'n', label: 'N', sortable: true }] } });
  const { session } = await open(d);
  const order = (): Json[] => (display(find(session.current(), 't'))['rows'] as { cells: { value: Json }[] }[]).map((r) => r.cells[0]!.value);
  assert.equal(code(await session.event(find(session.current(), 't').key, 'sort', { field: 'n', direction: 'asc' })), 'ok');
  assert.deepEqual(order(), [8, 7, 2, 5, 1, 6, 3, 4]);
  assert.equal(code(await session.event(find(session.current(), 't').key, 'sort', { field: 'n', direction: 'desc' })), 'ok');
  assert.deepEqual(order(), [1, 6, 2, 5, 7, 8, 3, 4], 'missing values stay last and ties keep the order given');
});

test('table: selection toggles by row key, single and multiple, only through select', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:table', id: 'one', props: { label: 'One', items: '=state.rows', columns: [{ field: 'name', label: 'Name' }] }, bind: { selected: 'state.picked' }, on: { select: { set: 'state.last', to: '=event.selected' } } },
        { control: 'core:table', id: 'many', props: { label: 'Many', items: '=state.rows', selection: 'multiple', columns: [{ field: 'name', label: 'Name' }] }, on: { select: { set: 'state.manyLast', to: '=event.index' } } },
      ],
    },
    { state: { rows: { type: 'any[]', initial: rows(3) }, picked: { type: 'any[]', initial: [] }, last: { type: 'any' }, manyLast: { type: 'integer?' } } },
  );
  const { app, session } = await open(d);
  const k = (id: string) => find(session.current(), id).key;
  assert.equal(code(await session.event(k('one'), 'select', { index: 1 })), 'ok');
  assert.deepEqual(state(app)['picked'], ['r1']);
  assert.deepEqual(state(app)['last'], ['r1']);
  assert.equal(code(await session.event(k('one'), 'select', { index: 2 })), 'ok');
  assert.deepEqual(state(app)['picked'], ['r2']);
  assert.equal(code(await session.event(k('one'), 'select', { index: 2 })), 'ok');
  assert.deepEqual(state(app)['picked'], [], 'picking the selected row again unpicks it');
  await session.event(k('many'), 'select', { index: 0 });
  await session.event(k('many'), 'select', { index: 2 });
  assert.deepEqual(find(session.current(), 'many').props['selected'], ['r0', 'r2']);
  const selectedRows = (display(find(session.current(), 'many'))['rows'] as { selected: boolean }[]).map((r) => r.selected);
  assert.deepEqual(selectedRows, [true, false, true]);
  // Picking a row is the select event: a painter cannot write the selection, so select always runs.
  assert.equal(Object.hasOwn(find(session.current(), 'one').writable, 'selected'), false);
  assert.equal(Object.hasOwn(find(session.current(), 'many').writable, 'selected'), false);
  assert.equal(code(await session.input(k('one'), 'selected', ['r0'])), 'action.forbidden');
  assert.equal(code(await session.input(k('many'), 'selected', [])), 'action.forbidden');
  assert.deepEqual(state(app)['picked'], []);
  assert.deepEqual(find(session.current(), 'many').props['selected'], ['r0', 'r2']);
  // A table whose rows cannot be picked offers neither.
  const plain = await open(viewDef({ control: 'core:table', id: 'plain', props: { label: 'Plain', items: rows(2), columns: [{ field: 'name', label: 'Name' }] } }));
  const t = find(plain.session.current(), 'plain');
  assert.equal(t.events.includes('select'), false);
  assert.equal(code(await plain.session.input(t.key, 'selected', ['r0'])), 'action.forbidden');
});

test('table: a partial table keeps the order it is given and pages by its total; a large complete table pages itself', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:table', id: 'partial', props: { label: 'Partial', items: '=state.rows', complete: false, pageSize: 4, total: 10, sort: { field: 'amount', direction: 'asc' }, columns: [{ field: 'amount', label: 'Amount', sortable: true }] } },
        { control: 'core:table', id: 'big', props: { label: 'Big', items: '=state.big', columns: [{ field: 'name', label: 'Name' }] } },
      ],
    },
    { state: { rows: { type: 'any[]', initial: rows(4) }, big: { type: 'any[]', initial: rows(150) } } },
  );
  const { session } = await open(d);
  const partial = find(session.current(), 'partial');
  const order = (display(partial)['rows'] as { id: string }[]).map((r) => r.id);
  assert.deepEqual(order, ['"r0"', '"r1"', '"r2"', '"r3"'], 'the app decides the order of a partial table');
  assert.equal(display(partial)['pageCount'], 3);
  assert.equal(code(await session.event(partial.key, 'page', { page: 3 })), 'ok');
  assert.equal(code(await session.event(partial.key, 'page', { page: 4 })), 'action.invalidInput');
  const big = find(session.current(), 'big');
  assert.equal(display(big)['pageSize'], TABLE_AUTO_PAGE_SIZE);
  assert.equal((display(big)['rows'] as unknown[]).length, TABLE_AUTO_PAGE_SIZE);
});

test('chart: select derives the record from its position and checks the series; a missing series color falls back to a category color', async () => {
  const d = viewDef(
    {
      control: 'core:chart',
      id: 'c',
      props: { kind: 'bar', label: 'By priority', items: '=state.rows', category: 'k', series: [{ field: 'v', label: 'Value', color: 'brandPurple' }, { field: 'w', label: 'Other', color: 'category2' }] },
      on: { select: { set: 'state.picked', to: '=[event.item.k, event.series]' } },
    },
    { state: { rows: { type: 'any[]', initial: [{ k: 'a', v: 1, w: 2 }, { k: 'b', v: 3, w: 4 }] }, picked: { type: 'any' } } },
  );
  const { app, session } = await open(d);
  const c = find(session.current(), 'c');
  assert.deepEqual((c.props['series'] as { color: string }[]).map((s) => s.color), ['category1', 'category2']);
  assert.ok(c.degraded.some((x) => x.includes('does not exist')), 'the node is marked degraded, in words that do not repeat the prop\'s value');
  assert.ok(session.hostDiagnostics().some((x) => x.detail === 'token: brandPurple'));
  assert.equal(code(await session.event(c.key, 'select', { index: 1, series: 'w' })), 'ok');
  assert.deepEqual(state(app)['picked'], ['b', 'w']);
  assert.equal(code(await session.event(c.key, 'select', { index: 1, series: 'k' })), 'action.invalidInput');
  assert.equal(code(await session.event(c.key, 'select', { index: 5, series: 'v' })), 'action.invalidInput');
});

test('choice: an option\'s swatch names a color as a canvas fill does; a color the design lacks falls back to accent and the node is degraded; icons pass through', async () => {
  const d = viewDef({
    control: 'core:choice',
    id: 'c',
    props: { label: 'Pen', options: [{ value: 'a', label: 'Teal', swatch: 'accent', icon: 'edit' }, { value: 'b', label: 'Plum', swatch: 'brandPlum' }, { value: 'c', label: 'Plain' }] },
    bind: { value: 'state.pen' },
  }, { state: { pen: { type: 'string?', initial: 'a' } } });
  const { session } = await open(d);
  const c = find(session.current(), 'c');
  assert.deepEqual(c.props['options'], [{ value: 'a', label: 'Teal', swatch: 'accent', icon: 'edit' }, { value: 'b', label: 'Plum', swatch: 'accent' }, { value: 'c', label: 'Plain' }]);
  assert.ok(c.degraded.some((x) => x.includes('does not exist')));
  assert.ok(session.hostDiagnostics().some((x) => x.detail === 'token: brandPlum'));
  assert.equal(code(await session.input(c.key, 'value', 'b')), 'ok');
  assert.equal(code(await session.input(c.key, 'value', 'brandPlum')), 'action.invalidInput');
});

test('canvas: pointer targets must be named shapes and keys must be listed', async () => {
  const d = viewDef(
    {
      control: 'core:canvas',
      id: 'cv',
      props: { label: 'Board', keys: ['a', 'Enter'], scene: [{ kind: 'rect', id: 'tile1', x: 0, y: 0, width: 0.5, height: 0.5, fill: 'accent' }, { kind: 'circle', x: 0.5, y: 0.5, r: 0.1, fill: 'nonsense' }] },
      on: { pointer: { set: 'state.hit', to: '=event.target' }, key: { set: 'state.key', to: '=event.key' } },
    },
    { state: { hit: { type: 'string?' }, key: { type: 'string?' } } },
  );
  const { app, session } = await open(d);
  const cv = find(session.current(), 'cv');
  assert.equal((cv.props['scene'] as { fill: string }[])[1]!.fill, 'accent', 'an unknown color token falls back');
  assert.equal(code(await session.event(cv.key, 'pointer', { phase: 'down', x: 0.1, y: 0.1, target: 'tile1' })), 'ok');
  assert.equal(state(app)['hit'], 'tile1');
  assert.equal(code(await session.event(cv.key, 'pointer', { phase: 'down', x: 0.1, y: 0.1, target: 'ghost' })), 'action.invalidInput');
  assert.equal(code(await session.event(cv.key, 'pointer', { phase: 'down', x: 0.1, y: 0.1, target: null })), 'ok');
  assert.equal(code(await session.event(cv.key, 'key', { key: 'a', phase: 'down', repeat: false })), 'ok');
  assert.equal(state(app)['key'], 'a');
  assert.equal(code(await session.event(cv.key, 'key', { key: 'q', phase: 'down', repeat: false })), 'action.invalidInput');
  assert.equal(code(await session.event(cv.key, 'key', { key: 'Tab', phase: 'down', repeat: false })), 'action.invalidInput');
});

test('a host can register a model for another catalog\'s control; without one its slots stay empty with a diagnostic', async () => {
  const d = viewDef(
    { control: 'vt:gallery', id: 'g', props: { label: 'Pictures', items: '=state.items' }, slots: { tile: { control: 'core:text', props: { value: '=`${index}:${item}`' } } } },
    { uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, vt: { id: 'org.openappdefinition.viewtest', version: '^1.0.0' } } }, state: { items: { type: 'string[]', initial: ['x', 'y'] } } },
  );
  const bare = await open(d);
  assert.deepEqual(find(bare.session.current(), 'g').slots, {});
  assert.ok(bare.session.current().diagnostics.some((x) => x.code === 'view.slot'));
  const withModel = await open(d, {
    models: {
      'org.openappdefinition.viewtest:gallery': {
        prepare: (ctx) => ({ slots: (ctx.node.props['items'] as string[]).map((item, index) => ({ slot: 'tile', id: String(index), locals: { item, index } })) }),
      },
    },
  });
  const tiles = findAll(withModel.session.current(), (n) => n.control === 'org.openappdefinition.core:text');
  assert.deepEqual(tiles.map((t) => t.props['value']), ['0:x', '1:y']);
});

test('a change the handler refuses or fails is not shown: the view shows what the app state says', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        {
          control: 'core:table',
          id: 'tbl',
          props: { label: 'Rows', items: '=state.rows', pageSize: 2, page: '=state.page', sort: '=state.sort', columns: [{ field: 'name', label: 'Name', sortable: true }] },
          on: { page: { run: 'goToPage', with: { page: '=event.page' } }, sort: { run: 'sortBy', with: { field: '=event.field' } } },
        },
        {
          control: 'core:choice',
          id: 'pick',
          props: { label: 'Pick', value: '=state.pick', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }] },
          on: { change: { run: 'setPick', with: { value: '=event.value' } } },
        },
        { control: 'core:textInput', id: 'echo', props: { label: 'Echo', value: '=state.word' }, on: { change: { set: 'state.seen', to: '=event.value' } } },
        { control: 'core:dialog', id: 'dlg', props: { title: 'Sure?', open: '=state.open' }, on: { dismiss: { run: 'closeDialog' } }, children: [] },
        { control: 'core:button', id: 'openDialog', props: { label: 'Open the dialog' }, on: { press: { set: 'state.open', to: true } } },
      ],
    },
    {
      state: {
        rows: { type: 'any[]', initial: rows(6) },
        page: { type: 'integer', initial: 1 },
        sort: { type: 'any', initial: null },
        pick: { type: 'string?', initial: 'a' },
        word: { type: 'string', initial: 'start' },
        seen: { type: 'string?' },
        open: { type: 'boolean', initial: false },
      },
      actions: {
        goToPage: { description: 'Show a page.', input: { page: { type: 'integer', description: 'The page.' } }, allow: 'input.page <= 2', steps: [{ set: 'state.page', to: '=input.page' }] },
        sortBy: { description: 'Sort.', input: { field: { type: 'string', description: 'The field.' } }, allow: 'false', steps: [] },
        setPick: { description: 'Pick.', input: { value: { type: 'string?', description: 'The pick.' } }, allow: "input.value != 'c'", steps: [{ set: 'state.pick', to: '=input.value' }] },
        closeDialog: { description: 'Close.', allow: 'false', steps: [{ set: 'state.open', to: false }] },
      },
    },
  );
  const { app, session } = await open(d);
  const node = (id: string) => find(session.current(), id);

  // An accepted page move shows at once.
  assert.equal(code(await session.event(node('tbl').key, 'page', { page: 2 })), 'ok');
  assert.equal(state(app)['page'], 2);
  assert.equal(node('tbl').props['page'], 2);
  assert.equal(display(node('tbl'))['page'], 2);
  // A refused one leaves the table on the page whose rows it shows, by event and by input.
  assert.equal(code(await session.event(node('tbl').key, 'page', { page: 3 })), 'action.forbidden');
  assert.equal(node('tbl').props['page'], 2);
  assert.equal(display(node('tbl'))['page'], 2);
  assert.equal(code(await session.input(node('tbl').key, 'page', 3)), 'action.forbidden');
  assert.equal(node('tbl').props['page'], 2);
  await session.settled();
  assert.equal(node('tbl').props['page'], 2, 'and stays there once everything has settled');
  // A refused sort undoes both the sort and the page it reset.
  assert.equal(code(await session.event(node('tbl').key, 'sort', { field: 'name', direction: 'desc' })), 'action.forbidden');
  assert.equal(node('tbl').props['sort'], null);
  assert.equal(node('tbl').props['page'], 2);

  // A choice whose value the app refuses keeps showing the app's value.
  assert.equal(code(await session.event(node('pick').key, 'change', { value: 'c' })), 'action.forbidden');
  assert.equal(node('pick').props['value'], 'a');
  assert.equal(code(await session.input(node('pick').key, 'value', 'c')), 'action.forbidden');
  assert.equal(node('pick').props['value'], 'a');
  assert.equal(code(await session.input(node('pick').key, 'value', 'b')), 'ok');
  assert.equal(node('pick').props['value'], 'b');

  // A change whose handler is accepted but leaves the author's value alone is kept, as before.
  assert.equal(code(await session.input(node('echo').key, 'value', 'typed')), 'ok');
  assert.equal(node('echo').props['value'], 'typed');
  assert.equal(state(app)['seen'], 'typed');

  // A dialog whose dismiss handler is refused stays open.
  assert.equal(code(await session.event(node('openDialog').key, 'press', {})), 'ok');
  assert.equal(code(await session.event(node('dlg').key, 'dismiss', {})), 'action.forbidden');
  assert.equal(node('dlg').props['open'], true);
  assert.equal(display(node('dlg'))['open'], true);
  assert.equal(code(await session.input(node('dlg').key, 'open', false)), 'action.forbidden');
  assert.equal(node('dlg').props['open'], true);

  // Nothing keeps writing once a refusal is undone.
  const revision = session.current().revision;
  await session.settled();
  await session.settled();
  assert.equal(session.current().revision, revision);
});

test('slider and number input refuse a value between their steps, counting from min or from 0', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:slider', id: 'secs', props: { label: 'Seconds', min: 30, max: 180, step: 15 } },
      { control: 'core:slider', id: 'tenths', props: { label: 'Tenths', min: 0, max: 1, step: 0.1 } },
      { control: 'core:slider', id: 'plain', props: { label: 'Plain', min: 0, max: 10 } },
      { control: 'core:numberInput', id: 'cents', props: { label: 'Cents', step: 0.01 } },
      { control: 'core:numberInput', id: 'odd', props: { label: 'Odd', min: 1, step: 2 } },
      { control: 'core:numberInput', id: 'free', props: { label: 'Free' } },
      { control: 'core:numberInput', id: 'stepped', props: { label: 'Stepped', step: 0.5, value: 0.3 } },
    ],
  });
  const { session } = await open(d);
  const k = (id: string) => find(session.current(), id).key;
  const value = (id: string) => find(session.current(), id).props['value'];
  assert.equal(code(await session.input(k('secs'), 'value', 37)), 'action.invalidInput');
  assert.equal(code(await session.event(k('secs'), 'change', { value: 37 })), 'action.invalidInput');
  assert.equal(code(await session.input(k('secs'), 'value', 45)), 'ok');
  assert.equal(value('secs'), 45);
  assert.equal(code(await session.input(k('secs'), 'value', 180)), 'ok');
  assert.equal(code(await session.input(k('tenths'), 'value', 0.3)), 'ok', '0.3 is three steps of 0.1');
  assert.equal(code(await session.input(k('tenths'), 'value', 0.1 + 0.2)), 'ok', 'and so is the sum a painter computes');
  assert.equal(code(await session.input(k('tenths'), 'value', 0.7)), 'ok');
  assert.equal(code(await session.input(k('tenths'), 'value', 0.25)), 'action.invalidInput');
  assert.equal(code(await session.input(k('plain'), 'value', 2.5)), 'action.invalidInput', 'the default step is 1');
  assert.equal(code(await session.input(k('cents'), 'value', 12.34)), 'ok');
  assert.equal(code(await session.input(k('cents'), 'value', 123456789.01)), 'ok');
  assert.equal(code(await session.input(k('cents'), 'value', -0.07)), 'ok', 'without min, steps count from 0');
  assert.equal(code(await session.input(k('cents'), 'value', 12.345)), 'action.invalidInput');
  assert.equal(code(await session.input(k('odd'), 'value', 4)), 'action.invalidInput', 'with min 1 and step 2, 4 is between steps');
  assert.equal(code(await session.input(k('odd'), 'value', 5)), 'ok');
  assert.equal(code(await session.input(k('odd'), 'value', null)), 'ok', 'an empty number input is not between steps');
  assert.equal(code(await session.input(k('free'), 'value', 1.2345)), 'ok', 'without step any number fits');
  assert.equal(code(await session.input(k('free'), 'value', -3)), 'ok');
  assert.deepEqual(find(session.current(), 'stepped').problems.map((p) => p.code), ['step'], 'a value the app holds between steps is a problem');
});

test('file input: a file of a kind accept excludes is refused, even when the host issued it', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:fileInput', id: 'docs', props: { label: 'Documents', multiple: true, accept: ['document', 'image', 'spreadsheet'] } },
      { control: 'core:fileInput', id: 'any', props: { label: 'Anything' } },
      { control: 'core:fileInput', id: 'held', props: { label: 'Held', multiple: true, accept: ['image'], value: [{ id: 'old', name: 'old.wav', mediaType: 'audio/wav' }] } },
    ],
  });
  const { session } = await open(d, { acceptFiles: () => true });
  const k = (id: string) => find(session.current(), id).key;
  const memo = { id: 'm', name: 'memo.wav', mediaType: 'audio/wav' };
  const pdf = { id: 'p', name: 'permit.pdf', mediaType: 'application/pdf' };
  const sheet = { id: 's', name: 'costs.xlsx', mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  const photo = { id: 'i', name: 'site.jpg', mediaType: 'image/jpeg; charset=binary' };
  const unknownType = { id: 'u', name: 'plan.PDF', mediaType: 'application/octet-stream' };
  const unknownSound = { id: 'v', name: 'voice.mp3', mediaType: '' };
  const r = await session.event(k('docs'), 'change', { value: [memo] });
  assert.equal(code(r), 'action.invalidInput');
  assert.match(!r.ok ? r.error.message : '', /kind/);
  assert.equal(code(await session.input(k('docs'), 'value', [pdf, memo])), 'action.invalidInput');
  assert.deepEqual(find(session.current(), 'docs').props['value'], []);
  assert.equal(code(await session.input(k('docs'), 'value', [pdf, sheet, photo])), 'ok');
  assert.equal(code(await session.input(k('docs'), 'value', [pdf, unknownType])), 'ok', 'a generic media type is told by the file name');
  assert.equal(code(await session.input(k('docs'), 'value', [pdf, unknownSound])), 'action.invalidInput');
  assert.equal(code(await session.input(k('any'), 'value', [memo])), 'ok', 'without accept every kind is taken');
  // A file the app put there may stay while others are removed or added.
  const held = find(session.current(), 'held').props['value'] as Json[];
  assert.equal(code(await session.input(k('held'), 'value', [...held, photo])), 'ok');
  assert.equal(code(await session.input(k('held'), 'value', [...held, memo])), 'action.invalidInput');
});
