import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualScheduler, code, find, findAll, nodes, open, state, top, viewDef } from './helpers.ts';
import { renderText } from '../src/index.ts';

const HOME = '/surfaces/visual/views/home/body';
/** Keys of the first visit of the start view. */
const KEY = `1:${HOME}`;

test('when: a node exists only while its expression is exactly true', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:text', id: 'on', when: 'state.flag', props: { value: 'shown' } },
        { control: 'core:text', id: 'bad', when: 'state.items[5] == 1', props: { value: 'failing expression' } },
        { control: 'core:button', id: 'flip', props: { label: 'Flip' }, on: { press: { set: 'state.flag', to: '=!state.flag' } } },
      ],
    },
    { state: { flag: { type: 'boolean', initial: false }, items: { type: 'integer[]', initial: [] } } },
  );
  const { session } = await open(d);
  const ids = () => nodes(session.current()).map((n) => n.id).filter((x) => x !== null);
  assert.deepEqual(ids(), ['flip']);
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.expression' && x.pointer === `${HOME}/children/1`), 'a failing when is reported');
  assert.equal(code(await session.event(find(session.current(), 'flip').key, 'press', {})), 'ok');
  assert.deepEqual(ids(), ['on', 'flip']);
});

test('each: one instance per element with as and index in scope, keyed by key, with position for missing or repeated keys', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:badge', id: 'm', each: { in: 'state.items', as: 'm', key: 'm.id' }, props: { label: '=`${index}:${m.name}`' } },
        { control: 'core:text', id: 'plain', each: { in: 'state.words' }, props: { value: '=`${index}=${item}`' } },
      ],
    },
    {
      state: {
        items: { type: 'any[]', initial: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'a', name: 'dup' }, { name: 'nokey' }] },
        words: { type: 'string[]', initial: ['x', 'y'] },
      },
    },
  );
  const { session } = await open(d);
  const tree = session.current();
  const badges = findAll(tree, (n) => n.id === 'm');
  assert.deepEqual(badges.map((b) => b.accessibility.label), ['0:A', '1:B', '2:dup', '3:nokey']);
  assert.deepEqual(
    badges.map((b) => b.key),
    [`${KEY}/children/0["a"]`, `${KEY}/children/0["b"]`, `${KEY}/children/0[#2]`, `${KEY}/children/0[#3]`],
  );
  const texts = findAll(tree, (n) => n.id === 'plain');
  assert.deepEqual(texts.map((t) => t.props['value']), ['0=x', '1=y']);
  assert.deepEqual(texts.map((t) => t.key), [`${KEY}/children/1[#0]`, `${KEY}/children/1[#1]`]);
  const keyDiags = tree.diagnostics.filter((x) => x.code === 'view.key').map((x) => x.message);
  assert.equal(keyDiags.length, 2, 'a repeated key and a missing key are both reported');
  assert.equal(new Set(nodes(tree).map((n) => n.key)).size, nodes(tree).length, 'keys are unique');
});

test('keys are stable across updates: an element keeps its key when others are added before it', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [{ control: 'core:button', each: { in: 'state.items', as: 'it', key: 'it.id' }, props: { label: '=it.name' }, on: { press: { run: 'addFirst' } } }] },
    {
      state: { items: { type: 'any[]', initial: [{ id: 'b', name: 'B' }] } },
      actions: { addFirst: { description: 'Add an item at the front.', steps: [{ set: 'state.items', to: "=[{'id': 'a', 'name': 'A'}] + state.items" }] } },
    },
  );
  const { session } = await open(d);
  const before = find(session.current(), 'B');
  assert.equal(code(await session.event(before.key, 'press', {})), 'ok');
  const after = find(session.current(), 'B');
  assert.equal(after.key, before.key);
  assert.equal(find(session.current(), 'A').key, `${KEY}/children/0["a"]`);
});

test('props: contract defaults, then the variant preset, then explicit props; the common props become node fields', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:button', id: 'a', props: { label: 'Plain' } },
      { control: 'core:button', id: 'b', props: { label: 'Primary', variant: 'primary' } },
      { control: 'core:button', id: 'c', props: { label: 'Danger but low', variant: 'danger', emphasis: 'low' } },
      { control: 'core:button', id: 'd', props: { label: 'Off', disabled: true, hidden: '=1 == 1' } },
      { control: 'core:button', id: 'e', props: { label: 'Unknown', variant: 'sparkly' } },
    ],
  });
  const { session } = await open(d);
  const t = session.current();
  assert.deepEqual(find(t, 'a').props, { label: 'Plain', emphasis: 'medium', destructive: false, iconOnly: false });
  assert.equal(find(t, 'b').props['emphasis'], 'high');
  assert.equal(find(t, 'b').variant, 'primary');
  assert.deepEqual(find(t, 'c').props, { label: 'Danger but low', emphasis: 'low', destructive: true, iconOnly: false }, 'explicit props win over the preset');
  assert.equal(find(t, 'd').disabled, true);
  assert.equal(find(t, 'd').hidden, true);
  assert.ok(!('hidden' in find(t, 'd').props) && !('variant' in find(t, 'b').props));
  assert.equal(find(t, 'e').variant, null);
  assert.ok(t.diagnostics.some((x) => x.code === 'view.variant' && x.message.includes('sparkly')));
});

test('an expression error in one prop is contained: the prop is left out so its default applies, the others are evaluated, and a diagnostic names it', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [{ control: 'core:stat', id: 's', props: { label: 'Total', value: 3, format: '=state.formats[3]', trend: '=state.trends[3]' } }] },
    { state: { trends: { type: 'any[]', initial: [] }, formats: { type: 'any[]', initial: [] } } },
  );
  const { session } = await open(d);
  const s = find(session.current(), 's');
  assert.equal(s.props['label'], 'Total');
  assert.equal(s.props['format'], 'plain', 'the failing prop is absent, so its default applies');
  assert.ok(!('trend' in s.props));
  const diag = session.current().diagnostics.find((x) => x.code === 'view.expression' && x.message.includes('trend'));
  assert.ok(diag !== undefined);
  assert.doesNotMatch(diag.message, /expression\.error/, 'a painter gets the presenter\'s own words, not the runtime\'s message');
  // The host gets the runtime's error code and message through the local session.
  const detail = session.hostDiagnostics().find((x) => x.code === 'view.expression' && x.message.includes('trend'));
  assert.match(detail?.detail ?? '', /^expression\.error: /);
  assert.ok((detail?.detail ?? '').length < 500);
});

test('a prop and a when that could not be evaluated say the kind of the failure, a cost budget run out in words, and no value', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:stat', id: 's', props: { label: 'Total', value: '=size(range(state.n))', trend: '=state.trends[3]' } },
        { control: 'core:text', id: 'w', when: 'state.secret / 0 > 1', props: { value: 'never' } },
      ],
    },
    { state: { n: { type: 'integer', initial: 60000 }, trends: { type: 'any[]', initial: [] }, secret: { type: 'integer', initial: 4242 } } },
  );
  const { session } = await open(d);
  const messages = session.current().diagnostics.filter((x) => x.code === 'view.expression').map((x) => x.message);
  assert.ok(messages.includes('the prop "value" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out'), messages.join('\n'));
  assert.ok(messages.includes('the prop "trend" could not be evaluated (missing); it is left out'), messages.join('\n'));
  assert.ok(messages.includes("the node's when could not be evaluated (divideByZero); the node is left out"), messages.join('\n'));
  assert.ok(messages.every((m) => !m.includes('4242') && !m.includes('60000')));
});

test('diagnostics a painter receives never carry a value of the app\'s state; the host still sees the runtime\'s message', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:text', id: 't', props: { value: '=string(number(state.secret))' } },
        { control: 'core:tabs', id: 'tabs', props: { selected: '=state.position' }, children: [{ control: 'core:group', props: { title: 'Only' } }] },
        { control: 'core:link', id: 'l', props: { label: 'Go', view: '=state.secret' } },
        { control: 'core:button', id: 'go', props: { label: 'Go' }, on: { press: { navigate: 'other', with: { id: '=state.secret' } } } },
      ],
    },
    {
      state: { secret: { type: 'any', initial: 'TOPSECRET-123', sensitive: true }, position: { type: 'integer', initial: 987654 } },
    },
    { other: { input: { id: { type: 'integer', description: 'Which.' } }, body: { control: 'core:text', props: { value: 'Other' } } } },
  );
  const { session } = await open(d);
  assert.equal(code(await session.event(find(session.current(), 'go').key, 'press', {})), 'ok');
  const surface = JSON.stringify(session.current().diagnostics);
  assert.doesNotMatch(surface, /TOPSECRET|987654/);
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.navigate'));
  const host = JSON.stringify(session.hostDiagnostics());
  assert.match(host, /TOPSECRET/, 'the host still sees what went wrong');
  assert.match(host, /987654/);
});

test('a failing required prop gives the node\'s placeholder, with its accessible label', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [{ control: 'core:stat', id: 's', props: { label: 'Total', value: '=state.items[3]' } }, { control: 'core:text', id: 'nothing', props: { value: '=state.missing' } }] },
    { state: { items: { type: 'integer[]', initial: [] }, missing: { type: 'string?' } } },
  );
  const { session } = await open(d);
  const s = find(session.current(), 's');
  assert.equal(s.control, null);
  assert.deepEqual(s.replaced, { requested: 'org.openappdefinition.core:stat', by: 'placeholder', note: 'the required prop "value" has no value' });
  assert.equal(s.accessibility.label, 'Total');
  assert.deepEqual(s.events, []);
  assert.equal(find(session.current(), 'nothing').replaced?.by, 'placeholder', 'a required prop whose value does not fit has no value either');
});

test('a prop that is really null is kept apart from a failure, and view bindings see env.surface as visual', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [{ control: 'core:progress', id: 'p', props: { label: 'Loading', value: '=state.amount' } }, { control: 'core:text', id: 's', props: { value: '=`${env.surface}`' } }] },
    { state: { amount: { type: 'number?' } } },
  );
  const { session } = await open(d);
  assert.equal(find(session.current(), 'p').props['value'], null);
  assert.ok(!session.current().diagnostics.some((x) => x.code === 'view.expression'));
  assert.equal(find(session.current(), 's').props['value'], 'visual');
});

test('the minute change of env.now resolves a view that reads it, and gives no new revision to one that does not', async () => {
  const reads = viewDef({ control: 'core:text', id: 'clock', props: { value: '=`${env.now}`' } });
  const ignores = viewDef({ control: 'core:text', id: 'still', props: { value: 'Nothing about time' } });
  const a = new ManualScheduler();
  const withClock = await open(reads, { schedule: a.schedule });
  const b = new ManualScheduler();
  const withoutClock = await open(ignores, { schedule: b.schedule });
  const firstA = withClock.session.current();
  const firstB = withoutClock.session.current();
  for (const { clock, app } of [withClock, withoutClock]) {
    clock.advance(60_000);
    await app.settled();
  }
  assert.ok(a.size > 0, 'the change naming env.now scheduled a resolve');
  a.flush();
  b.flush();
  assert.equal(withClock.session.current().revision, firstA.revision + 1);
  assert.notEqual(find(withClock.session.current(), 'clock').props['value'], find(firstA, 'clock').props['value']);
  assert.equal(withoutClock.session.current().revision, firstB.revision, 'nothing changed, so no new revision');
  assert.equal(withoutClock.session.current(), firstB);
});

test('a prop of the wrong type is left out with a diagnostic, so a painter only sees values that fit the contract', async () => {
  const d = viewDef({ control: 'core:heading', id: 'h', props: { value: 'Title', level: '=state.level' } }, { state: { level: { type: 'any', initial: 'big' } } });
  const { session } = await open(d);
  const h = find(session.current(), 'h');
  assert.equal(h.props['level'], 2, 'the default stays');
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.prop' && x.message.includes('level')));
});

test('bind: a bound prop shows the state value; an input writes through the binding', async () => {
  const d = viewDef({ control: 'core:textInput', id: 'name', props: { label: 'Name' }, bind: { value: 'state.name' } }, { state: { name: { type: 'string?', initial: 'Ada' } } });
  const { app, session } = await open(d);
  const n = find(session.current(), 'name');
  assert.equal(n.props['value'], 'Ada');
  assert.deepEqual(n.writable, { value: 'bound' });
  assert.equal(code(await session.input(n.key, 'value', 'Grace')), 'ok');
  assert.equal(state(app)['name'], 'Grace');
  await session.settled();
  assert.equal(find(session.current(), 'name').props['value'], 'Grace');
});

test('local view state: an unbound bindable prop is seeded from its value, kept per key, follows the author when the value changes, and is dropped when the node disappears', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:toggle', id: 't', when: 'state.show', props: { label: 'Booked', value: '=state.booked' } },
        { control: 'core:button', id: 'hide', props: { label: 'Toggle visibility' }, on: { press: { set: 'state.show', to: '=!state.show' } } },
        { control: 'core:button', id: 'book', props: { label: 'Book' }, on: { press: { set: 'state.booked', to: '=!state.booked' } } },
      ],
    },
    { state: { show: { type: 'boolean', initial: true }, booked: { type: 'boolean', initial: false } } },
  );
  const { session } = await open(d);
  const t = find(session.current(), 't');
  assert.deepEqual(t.writable, { value: 'local' });
  assert.equal(t.props['value'], false);
  assert.equal(code(await session.input(t.key, 'value', true)), 'ok');
  assert.equal(find(session.current(), 't').props['value'], true, 'the local value is shown');
  // The author's value changes: the local value follows it.
  assert.equal(code(await session.event(find(session.current(), 'book').key, 'press', {})), 'ok');
  await session.settled();
  assert.equal(find(session.current(), 't').props['value'], true);
  assert.equal(code(await session.event(find(session.current(), 'book').key, 'press', {})), 'ok');
  await session.settled();
  assert.equal(find(session.current(), 't').props['value'], false, 'the author changed it back, and the local value followed');
  assert.equal(code(await session.input(t.key, 'value', true)), 'ok');
  // Hide and show again: the local value was dropped with the node.
  await session.event(find(session.current(), 'hide').key, 'press', {});
  await session.settled();
  assert.throws(() => find(session.current(), 't'));
  await session.event(find(session.current(), 'hide').key, 'press', {});
  await session.settled();
  assert.equal(find(session.current(), 't').props['value'], false);
});

test('the tree is plain, frozen JSON that shares nothing with the app state', async () => {
  const d = viewDef({ control: 'core:chart', id: 'c', props: { kind: 'bar', label: 'Chart', items: '=state.rows', category: 'k', series: [{ field: 'v', label: 'V' }] } }, { state: { rows: { type: 'any[]', initial: [{ k: 'a', v: 1, secret: 'hidden field' }] } } });
  const { app, session } = await open(d);
  const tree = session.current();
  assert.deepEqual(JSON.parse(JSON.stringify(tree)), tree);
  assert.ok(Object.isFrozen(tree) && Object.isFrozen(top(tree).root!) && Object.isFrozen(find(tree, 'c').props));
  assert.throws(() => {
    (find(tree, 'c').props['items'] as { v: number }[])[0]!.v = 99;
  });
  assert.equal((state(app)['rows'] as { v: number }[])[0]!.v, 1);
  assert.ok(!JSON.stringify(tree).includes('hidden field'), 'a chart passes on only the fields it plots');
});

test('children of a control that takes many are resolved in order', async () => {
  const d = viewDef({ control: 'core:stack', children: [{ control: 'core:group', id: 'g', props: { title: 'G' }, children: [{ control: 'core:text', props: { value: 'a' } }, { control: 'core:text', props: { value: 'b' } }] }] });
  const { session } = await open(d);
  assert.deepEqual(find(session.current(), 'g').children.map((c) => c.props['value']), ['a', 'b']);
});

test('the title is evaluated with the view input, and accessibility facts come from the contract', async () => {
  const d = viewDef({ control: 'core:numberInput', id: 'n', props: { label: 'Amount' }, bind: { value: 'state.amount' } }, { state: { amount: { type: 'number?' } } });
  const { session } = await open(d);
  const n = find(session.current(), 'n');
  assert.equal(top(session.current()).title, 'Home');
  assert.equal(n.accessibility.role, 'spinbutton');
  assert.deepEqual(n.accessibility.alternateRoles, ['textbox']);
  assert.equal(n.accessibility.label, 'Amount');
  assert.deepEqual(n.accessibility.keyboard.map((k) => k.key), ['ArrowUp', 'ArrowDown']);
  assert.equal(n.control, 'org.openappdefinition.core:numberInput');
  assert.equal(n.pointer, HOME);
  assert.deepEqual(n.part, []);
});

test('bursts of state changes are coalesced into one resolve', async () => {
  const d = viewDef({ control: 'core:text', id: 't', props: { value: '=`${state.n}`' } }, {
    state: { n: { type: 'integer', initial: 0 } },
    actions: { inc: { description: 'Add one.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } },
  });
  const scheduler = new ManualScheduler();
  const { app, session } = await open(d, { schedule: scheduler.schedule });
  const seen: number[] = [];
  session.subscribe((v) => seen.push(v.revision));
  
  for (let i = 0; i < 5; i++) await app.invoke('inc', {}, { surface: null });
  await app.settled();
  assert.equal(scheduler.size, 1, 'one resolve is scheduled for the whole burst');
  assert.equal(find(session.current(), 't').props['value'], '0', 'nothing is resolved until the scheduled run');
  scheduler.flush();
  assert.equal(find(session.current(), 't').props['value'], '5');
  assert.equal(seen.length, 1);
});

test('renderText is deterministic and shows roles, labels, values and state', async () => {
  const d = viewDef({
    control: 'core:stack',
    children: [
      { control: 'core:heading', props: { value: 'Hello', level: 1 } },
      { control: 'core:toggle', props: { label: 'Dark', value: true } },
      { control: 'core:button', props: { label: 'Go', disabled: true } },
    ],
  });
  const a = await open(d);
  const b = await open(d);
  const text = renderText(a.session.current());
  assert.equal(text, renderText(b.session.current()));
  assert.match(text, /heading \(heading\) level 1 "Hello"/);
  assert.match(text, /switch \(toggle\) "Dark" on/);
  assert.match(text, /button \(button\) "Go" \[disabled\]/);
});
