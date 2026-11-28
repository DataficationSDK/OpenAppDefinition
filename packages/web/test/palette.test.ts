/** A choice drawn as a palette of colors or tools, its fallbacks, the words for `required`, and the tools of a canvas, against hand-built nodes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderText } from '@openappdefinition/view';
import type { Json, ViewNode } from '@openappdefinition/view';
import { fire, node, paint, settle, view } from './paint-helpers.ts';
import { PALETTE_LIMIT, choiceForm } from '../src/controls/inputs.ts';
import { isTool, toolLayout, toolNodes } from '../src/controls/canvas.ts';
import { hasIcon } from '../src/controls/icons.ts';

const writable = { value: 'bound' as const };
const choice = (props: Record<string, unknown>, key = '/i'): ViewNode => node('choice', props as never, { key, events: ['change'], writable });
const COLORS = [
  { value: 'text', label: 'Black', swatch: 'text' },
  { value: 'accent', label: 'Teal', swatch: 'accent', description: 'The color of the app' },
  { value: 'danger', label: 'Red', swatch: 'danger' },
];
const TOOLS = [
  { value: 'pen', label: 'Pen', icon: 'edit' },
  { value: 'eraser', label: 'Eraser', icon: 'eraser' },
  { value: 'line', label: 'Line', icon: 'line' },
];

test('which form a choice takes: a palette when every option has a color, or every option a symbol the host draws, up to twelve', () => {
  assert.equal(PALETTE_LIMIT, 12);
  const s = (n: number) => Array.from({ length: n }, () => ({ swatch: 'accent' }));
  const i = (n: number) => Array.from({ length: n }, () => ({ icon: 'edit' }));
  assert.equal(choiceForm(s(1)), 'swatch');
  assert.equal(choiceForm(s(12)), 'swatch');
  assert.equal(choiceForm(s(13)), 'select');
  assert.equal(choiceForm(i(12)), 'icon');
  assert.equal(choiceForm(i(13)), 'select');
  assert.equal(choiceForm([...s(2), { swatch: undefined }]), 'radio', 'a mix is drawn as before');
  assert.equal(choiceForm([...i(2), {}]), 'radio');
  assert.equal(choiceForm([...i(3), ...s(3)]), 'select');
  assert.equal(choiceForm([{ icon: 'edit', swatch: 'text' }, { icon: 'line', swatch: 'accent' }]), 'swatch', 'colors are drawn when every option has one');
  assert.equal(choiceForm([]), 'select');
});

test('the outline of a view names the form the page draws a choice in, with its role, in every case', async () => {
  const sw = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ value: `s${from + i}`, label: `Color ${from + i}`, swatch: 'accent' }));
  const ic = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ value: `i${from + i}`, label: `Tool ${from + i}`, icon: 'edit' }));
  const plain = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ value: `p${from + i}`, label: `Plain ${from + i}` }));
  const cases: [string, Json[]][] = [
    ['no options', []],
    ...[1, 4, 5, 12, 13].map((n): [string, Json[]] => [`${n} colors`, sw(n)]),
    ...[1, 4, 5, 12, 13].map((n): [string, Json[]] => [`${n} symbols`, ic(n)]),
    ['3 plain', plain(3)],
    ['6 plain', plain(6)],
    ['colors and symbols', [...sw(2), ...ic(2)]],
    ['colors and symbols beyond four', [...sw(3), ...ic(3)]],
    ['one without a color', [...sw(3), ...plain(1)]],
    ['one without a symbol', [...ic(5), ...plain(1)]],
    ['a symbol the host does not draw', [...ic(2), { value: 'x', label: 'Lasso', icon: 'lasso' }]],
    ['both on every option', [{ value: 'a', icon: 'edit', swatch: 'text' }, { value: 'b', icon: 'line', swatch: 'accent' }]],
    ['twelve and a repeated value', [...sw(12), { value: 's3', label: 'Again', swatch: 'danger' }]],
    ['an option without a usable value', [...ic(3), { value: { no: 1 }, label: 'Odd' } as Json]],
    ['numbers and booleans', [{ value: 1, label: 'One', swatch: 'text' }, { value: true, label: 'Yes', swatch: 'accent' }, { value: '1', label: 'Text one', swatch: 'danger' }]],
  ];
  for (const [name, options] of cases) {
    const tree = view(choice({ label: 'Pick', options: options as Json, value: null }));
    const p = paint(tree);
    const el = p.el('/i');
    const palette = el.querySelector('fieldset.oad-c-palette');
    const drawn = palette !== null ? palette.getAttribute('data-kind') : el.querySelector('select') !== null ? 'select' : el.querySelector('fieldset[role="radiogroup"]') !== null ? 'radio' : 'none';
    await p.close();
    const text = renderText(tree, { drawsIcon: hasIcon });
    const line = text.split('\n').find((l) => l.includes('(choice)'))!;
    const named = line.includes('(choice) "Pick" color palette ') ? 'swatch' : line.includes('(choice) "Pick" symbol palette ') ? 'icon' : line.startsWith('- combobox (choice)') ? 'select' : line.startsWith('- radiogroup (choice)') ? 'radio' : 'none';
    assert.equal(named, drawn, `${name}: ${line}`);
    assert.ok(line.startsWith(drawn === 'select' ? '- combobox (choice)' : '- radiogroup (choice)'), `${name}: the role the page gives it`);
    // Where options name colors or symbols and no palette is drawn, the line says why.
    const pictured = (options as Record<string, unknown>[]).some((o) => typeof o['swatch'] === 'string' || typeof o['icon'] === 'string');
    assert.equal(/\[not a palette: /.test(line), pictured && drawn !== 'swatch' && drawn !== 'icon', `${name}: ${line}`);
  }
});

test('a palette of colors is one radio group named by its label: each option a radio named by its label, with its description, the picked one marked', async () => {
  const p = paint(view(choice({ label: 'Pen color', options: COLORS, value: 'accent', hint: 'The color of new lines' })));
  const group = p.el('/i').querySelector('fieldset') as HTMLFieldSetElement;
  assert.equal(group.getAttribute('role'), 'radiogroup');
  assert.equal(group.getAttribute('data-kind'), 'swatch');
  const legend = group.querySelector('legend') as HTMLElement;
  assert.equal(legend.textContent, 'Pen color');
  assert.equal(group.getAttribute('aria-labelledby'), legend.id);
  assert.equal(group.getAttribute('aria-describedby'), (group.querySelector('p.oad-help') as HTMLElement).id);
  const radios = Array.from(group.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
  assert.equal(radios.length, 3);
  assert.equal(new Set(radios.map((r) => r.name)).size, 1, 'one group: one tab stop');
  assert.deepEqual(radios.map((r) => r.checked), [false, true, false]);
  const items = radios.map((r) => r.closest('label') as HTMLLabelElement);
  assert.deepEqual(items.map((l) => l.htmlFor), radios.map((r) => r.id));
  // The accessible name of a radio is its label's text, leaving out what is hidden (the description, which is tied by aria-describedby).
  const shown = (el: Element): string => Array.from(el.childNodes).map((c) => (c.nodeType === 3 ? c.textContent : c.nodeType === 1 && !(c as HTMLElement).hidden ? shown(c as Element) : '')).join('');
  assert.deepEqual(items.map(shown), ['Black', 'Teal', 'Red'], 'the label is the name, and the tip');
  assert.deepEqual(items.map((l) => l.hasAttribute('data-checked')), [false, true, false]);
  assert.equal(items[1]!.querySelector('.oad-c-button-tip')?.textContent, 'Teal');
  const desc = radios[1]!.getAttribute('aria-describedby');
  assert.equal(p.el('/i').querySelector(`[id="${desc}"]`)?.textContent, 'The color of the app');
  assert.equal(radios[0]!.getAttribute('aria-describedby'), null);
  const dots = Array.from(group.querySelectorAll('.oad-c-dot')) as HTMLElement[];
  assert.equal(dots.length, 3);
  for (const d of dots) assert.equal(d.getAttribute('aria-hidden'), 'true');
  assert.ok(dots.every((d) => /^#[0-9a-f]{6}$/i.test(d.style.getPropertyValue('--oad-c-dot-color'))), 'each dot is given a color of the design');
  // Choosing sends the option's value as a radio does.
  radios[2]!.checked = true;
  fire(p.window, radios[2]!, 'change');
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 'danger' });
  await p.close();
});

test('a palette of tools draws each symbol, keeps disabled and invalid as the radio form shows them, and gives way when a symbol is not drawn', async () => {
  const p = paint(view(choice({ label: 'Tool', options: TOOLS, value: 'pen' })));
  let group = p.el('/i').querySelector('fieldset') as HTMLFieldSetElement;
  assert.equal(group.getAttribute('data-kind'), 'icon');
  assert.deepEqual(Array.from(group.querySelectorAll('svg')).map((s) => s.getAttribute('data-icon')), ['edit', 'eraser', 'line']);
  p.session.push(view(choice({ label: 'Tool', options: TOOLS, value: 'pen' }, '/i'), {}));
  await settle();
  p.session.push(view({ ...choice({ label: 'Tool', options: TOOLS, value: null, required: true }), disabled: true, problems: [{ code: 'error', message: 'Pick a tool.' }] } as ViewNode));
  await settle();
  group = p.el('/i').querySelector('fieldset') as HTMLFieldSetElement;
  assert.equal(group.disabled, true);
  assert.equal(group.getAttribute('aria-invalid'), 'true');
  assert.equal(group.getAttribute('aria-required'), null, 'outside a form nothing requires a pick, so nothing announces it');
  assert.match(p.el('/i').querySelector('.oad-error')?.textContent ?? '', /Pick a tool\./);
  // One option names a symbol this host does not draw: the choice is drawn with its labels, not with an empty button.
  p.session.push(view(choice({ label: 'Tool', options: [...TOOLS, { value: 'lasso', label: 'Lasso', icon: 'lasso' }], value: 'pen' })));
  await settle();
  group = p.el('/i').querySelector('fieldset') as HTMLFieldSetElement;
  assert.equal(group.classList.contains('oad-c-palette'), false);
  assert.deepEqual(Array.from(group.querySelectorAll('.oad-c-option-label')).map((e) => e.textContent), ['Pen', 'Eraser', 'Line', 'Lasso']);
  assert.deepEqual(Array.from(group.querySelectorAll('.oad-c-option')).map((o) => o.querySelector('.oad-c-option-mark svg')?.getAttribute('data-icon') ?? null), ['edit', 'eraser', 'line', null], 'in the radio form an option shows its symbol before its label');
  await p.close();
});

test('thirteen options are a drop-down; a mix of options with and without a color are radio buttons, the color before the label', async () => {
  const thirteen = Array.from({ length: 13 }, (_, i) => ({ value: `c${i}`, label: `Color ${i}`, swatch: 'accent' }));
  const p = paint(view(choice({ label: 'Color', options: thirteen, value: null })));
  assert.ok(p.el('/i').querySelector('select'));
  assert.equal(p.el('/i').querySelector('.oad-c-palette'), null);
  p.session.push(view(choice({ label: 'Color', options: [COLORS[0], { value: 'none', label: 'No color' }], value: null })));
  await settle();
  const options = Array.from(p.el('/i').querySelectorAll('.oad-c-option'));
  assert.equal(options.length, 2);
  assert.ok(options[0]!.querySelector('.oad-c-option-mark .oad-c-dot'));
  assert.equal(options[1]!.querySelector('.oad-c-option-mark'), null, 'an option without a color is drawn as before');
  // A choice without colors or symbols is drawn exactly as before: no mark at all.
  p.session.push(view(choice({ label: 'Size', options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }], value: 's' })));
  await settle();
  assert.equal(p.el('/i').querySelector('.oad-c-option-mark, .oad-c-palette'), null);
  await p.close();
});

test('a required input says so inside a form, in the words beside its label and to a screen reader, and neither outside one', async () => {
  const inputs: [string, Record<string, Json>][] = [
    ['textInput', { label: 'Name' }],
    ['numberInput', { label: 'Seats' }],
    ['dateInput', { label: 'Leaving on' }],
    ['choice', { label: 'Size', options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }] }],
    ['choice', { label: 'Country', options: ['A', 'B', 'C', 'D', 'E', 'F'].map((c) => ({ value: c, label: c })) }],
    ['choice', { label: 'Pen color', options: COLORS as Json }],
    ['choice', { label: 'Tool', options: TOOLS as Json }],
    ['multiChoice', { label: 'Days', options: [{ value: 'mo', label: 'Monday' }] }],
    ['fileInput', { label: 'Receipt' }],
  ];
  const nodes = (prefix: string) => inputs.map(([name, props], i) => node(name, { ...props, required: true }, { key: `${prefix}${i}`, events: ['change'], writable }));
  const p = paint(view(node('stack', {}, { key: '/s', children: [...nodes('/out'), node('form', { submitLabel: 'Send' }, { key: '/f', events: ['submit'], children: nodes('/in') })] })));
  for (let i = 0; i < inputs.length; i++) {
    const label = (key: string) => (p.el(key).querySelector('.oad-label') as HTMLElement).textContent;
    const name = String(inputs[i]![1]['label']);
    assert.equal(label(`/out${i}`), name, `${inputs[i]![0]} outside a form`);
    assert.equal(label(`/in${i}`), `${name} (required)`, `${inputs[i]![0]} inside a form`);
    // Outside a form nothing is announced as required; inside one the control that takes aria-required carries it.
    assert.equal(p.el(`/out${i}`).querySelector('[aria-required]'), null, `${inputs[i]![0]} outside a form is not announced as required`);
    const announced = Array.from(p.el(`/in${i}`).querySelectorAll('[aria-required]'));
    if (['multiChoice', 'fileInput'].includes(inputs[i]![0])) assert.equal(announced.length, 0, `${inputs[i]![0]} is named with the words alone`);
    else assert.deepEqual(announced.map((el) => el.getAttribute('aria-required')), ['true'], `${inputs[i]![0]} inside a form is announced as required`);
  }

  await p.close();
});

test('the tools of a canvas: a stack in the slot gives its controls in order, drawn in a strip named for the canvas', async () => {
  const tool = choice({ label: 'Tool', options: TOOLS, value: 'pen' }, '/c/tool');
  const clear = node('button', { label: 'Clear', icon: 'delete', iconOnly: true }, { key: '/c/clear', events: ['press'] });
  const canvasNode = (slotNodes: ViewNode[]): ViewNode => ({ ...node('canvas', { label: 'Board', aspect: 2, scene: [] }, { key: '/c' }), slots: { tools: [{ id: '', nodes: slotNodes }] } });
  assert.deepEqual(toolNodes(canvasNode([node('stack', {}, { key: '/c/s', children: [tool, clear] })])).map((n) => n.key), ['/c/tool', '/c/clear']);
  assert.deepEqual(toolNodes(canvasNode([tool])).map((n) => n.key), ['/c/tool']);
  const p = paint(view(canvasNode([node('stack', {}, { key: '/c/s', children: [tool, clear] })])));
  const strip = p.el('/c').querySelector('.oad-c-canvas-tools') as HTMLElement;
  assert.equal(strip.getAttribute('role'), 'group');
  assert.equal(strip.getAttribute('aria-label'), 'Tools for Board');
  // The slot's stack is drawn in the strip, its controls one under another.
  assert.deepEqual(Array.from(strip.children).map((s) => s.getAttribute('data-oad-key')), ['/c/s']);
  assert.deepEqual(Array.from(strip.children[0]!.children).map((s) => s.getAttribute('data-oad-key')), ['/c/tool', '/c/clear']);
  const card = p.el('/c').querySelector('.oad-c-canvas-card') as HTMLElement;
  assert.equal(card.hasAttribute('data-card'), true);
  assert.equal(card.hasAttribute('data-tools'), true);
  // Without tools and without actions nothing of the card is drawn.
  p.session.push(view(node('canvas', { label: 'Board', aspect: 2, scene: [] }, { key: '/c' })));
  await settle();
  assert.equal(p.el('/c').querySelector('.oad-c-canvas-tools, .oad-c-head'), null);
  assert.equal((p.el('/c').querySelector('.oad-c-canvas-card') as HTMLElement).hasAttribute('data-card'), false);
  await p.close();
});

test('the tools slot of a canvas: palettes and icon-only buttons are tools, drawn in the strip; anything else is a setting, drawn in the bar at the foot of the card', async () => {
  const tool = choice({ label: 'Tool', options: TOOLS, value: 'pen' }, '/c/tool');
  const ink = choice({ label: 'Ink', options: COLORS, value: 'accent' }, '/c/ink');
  const clear = node('button', { label: 'Clear', icon: 'delete', iconOnly: true }, { key: '/c/clear', events: ['press'] });
  const save = node('button', { label: 'Save' }, { key: '/c/save', events: ['press'] });
  const unknownIcon = node('button', { label: 'Spray', icon: 'no-such-symbol', iconOnly: true }, { key: '/c/spray', events: ['press'] });
  const size = node('slider', { label: 'Pen size', min: 1, max: 12, value: 4 }, { key: '/c/size', events: ['change'], writable });
  const radio = choice({ label: 'Mode', options: [{ value: 'a', label: 'Draw' }, { value: 'b', label: 'Erase' }], value: 'a' }, '/c/mode');
  assert.deepEqual([tool, ink, clear, save, unknownIcon, size, radio].map(isTool), [true, true, true, false, false, false, false]);
  const canvasNode = (slotNodes: ViewNode[]): ViewNode => ({ ...node('canvas', { label: 'Board', aspect: 2, scene: [] }, { key: '/c' }), slots: { tools: [{ id: '', nodes: slotNodes }] } });
  const keys = (l: { strip: ViewNode[]; settings: ViewNode[] }): { strip: string[]; settings: string[] } => ({ strip: l.strip.map((n) => n.key), settings: l.settings.map((n) => n.key) });
  // A stack of tools alone is drawn in the strip as it is; a stack with a setting gives its controls one by one, in order.
  assert.deepEqual(keys(toolLayout(canvasNode([node('stack', {}, { key: '/c/s', children: [tool, ink, clear] })]))), { strip: ['/c/s'], settings: [] });
  assert.deepEqual(keys(toolLayout(canvasNode([node('stack', {}, { key: '/c/s', children: [tool, size, ink, radio] })]))), { strip: ['/c/tool', '/c/ink'], settings: ['/c/size', '/c/mode'] });
  assert.deepEqual(keys(toolLayout(canvasNode([size]))), { strip: [], settings: ['/c/size'] });
  const p = paint(view(canvasNode([node('stack', {}, { key: '/c/s', children: [ink, size] })])));
  const card = p.el('/c').querySelector('.oad-c-canvas-card') as HTMLElement;
  assert.deepEqual(Array.from(card.children).map((c) => c.className), ['oad-c-canvas-body', 'oad-c-canvas-settings']);
  assert.equal(card.querySelector('.oad-c-canvas-settings')!.getAttribute('aria-label'), 'Tool settings for Board');
  assert.equal(card.querySelector('.oad-c-canvas-settings [data-oad-key="/c/size"]') !== null, true);
  assert.equal(card.querySelector('.oad-c-canvas-tools [data-oad-key="/c/ink"]') !== null, true);
  await p.close();
});
