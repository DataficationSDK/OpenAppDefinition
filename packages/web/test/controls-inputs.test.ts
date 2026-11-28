/** Renderers of the input and action controls, against hand-built nodes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fire, node, paint, press, settle, type, view, wait } from './paint-helpers.ts';
import { BASE_CSS } from '../src/index.ts';

const writable = { value: 'bound' as const };
const input = (name: string, props: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  node(name, props as never, { key: '/i', events: ['change'], writable, ...extra });

function labelOf(scope: Element, control: Element): string {
  const id = control.getAttribute('id');
  const label = id === null ? null : scope.querySelector(`label[for="${id}"]`);
  return label?.textContent ?? '';
}

test('textInput: a labelled field, typing is sent at a pace, empty text is null, problems are tied to the field', async () => {
  const p = paint(view(input('textInput', { label: 'Destination', hint: 'A city', required: true, maxLength: 40 }, { problems: [{ code: 'required', message: 'Enter a value.' }] })));
  const field = p.el('/i').querySelector('input') as HTMLInputElement;
  // Not inside a form, so the label does not say it is required; aria-required still does (palette.test.ts holds the words inside a form).
  assert.equal(labelOf(p.el('/i'), field), 'Destination');
  assert.equal(field.getAttribute('maxlength'), '40');
  assert.equal(field.getAttribute('aria-required'), 'true');
  const hint = p.el('/i').querySelector('.oad-help') as HTMLElement;
  assert.equal(field.getAttribute('aria-describedby'), hint.id);
  // Not shown before the person has touched the field.
  assert.equal(field.getAttribute('aria-invalid'), null);
  type(p.window, field, 'L');
  type(p.window, field, 'Li');
  type(p.window, field, 'Lisbon');
  assert.equal(p.session.requests.length, 0);
  await wait(60);
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'input', key: '/i', prop: 'value', value: 'Lisbon' }]);
  type(p.window, field, '');
  fire(p.window, field, 'blur', { bubbles: false });
  await settle();
  assert.deepEqual(p.session.requests[1], { kind: 'input', key: '/i', prop: 'value', value: null });
  const error = p.el('/i').querySelector('.oad-error') as HTMLElement;
  assert.equal(error.hidden, false);
  assert.match(error.textContent ?? '', /Enter a value\./);
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  assert.ok((field.getAttribute('aria-describedby') ?? '').split(' ').includes(error.id));
  await p.close();
});

test('textInput: kind and multiline choose the native field; the author’s error shows at once', async () => {
  const p = paint(view(input('textInput', { label: 'Mail', kind: 'email', error: 'That address bounced.' }, { problems: [{ code: 'error', message: 'That address bounced.' }] })));
  const field = p.el('/i').querySelector('input') as HTMLInputElement;
  assert.equal(field.getAttribute('type'), 'email');
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  p.session.push(view(input('textInput', { label: 'Notes', multiline: true, value: 'abc' })));
  await settle();
  const area = p.el('/i').querySelector('textarea') as HTMLTextAreaElement;
  assert.equal(area.value, 'abc');
  assert.equal(p.el('/i').querySelectorAll('input').length, 0);
  p.session.push(view(input('textInput', { label: 'Secret', kind: 'secret' })));
  await settle();
  assert.equal((p.el('/i').querySelector('input') as HTMLInputElement).getAttribute('type'), 'password');
  await p.close();
});

test('numberInput: a spinbutton that reads the locale, formats with Intl, steps with arrows and converts percent', async () => {
  const p = paint(view(input('numberInput', { label: 'Amount', format: 'currency', currency: 'USD', value: 1500, step: 0.01, min: 0 })), { locale: 'en-US' });
  const field = p.el('/i').querySelector('input') as HTMLInputElement;
  assert.equal(field.getAttribute('role'), 'spinbutton');
  assert.equal(field.value, '1,500');
  assert.equal(p.el('/i').querySelector('.oad-c-adorn')?.textContent, '$');
  assert.equal(field.getAttribute('aria-valuetext'), '$1,500.00');
  type(p.window, field, '1,250.5');
  await wait(60);
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 1250.5 });
  p.session.push(view(input('numberInput', { label: 'Amount', format: 'currency', currency: 'USD', value: 1250.5, step: 0.01, min: 0 })));
  await settle();
  press(p.window, field, 'ArrowUp');
  await wait(60);
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 1250.51 });
  const before = p.session.requests.length;
  type(p.window, field, 'twelve');
  await wait(60);
  await settle();
  assert.equal(p.session.requests.length, before);
  assert.match(p.el('/i').querySelector('.oad-error')?.textContent ?? '', /not a number/);
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  p.session.push(view(input('numberInput', { label: 'Share', format: 'percent', value: 0.25 })));
  await settle();
  type(p.window, field, '40');
  await wait(60);
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 0.4 });
  await p.close();
});

test('dateInput: on an iPhone or iPad the page draws the field, so it keeps the width and height of the other fields', () => {
  // Left to itself the browser there sizes a date field apart from the rules for fields: it sticks out of its place and is lower than its neighbours.
  const block = /@supports \(-webkit-touch-callout: none\) \{([^@]*?)\n\}/.exec(BASE_CSS)?.[1] ?? '';
  assert.match(block, /\.oad-root \.oad-c-date \{[^}]*-webkit-appearance: none; appearance: none;/);
  assert.match(block, /\.oad-root \.oad-c-date::-webkit-date-and-time-value \{[^}]*text-align: start;/);
  // The field itself carries the class those rules name, in each of its modes.
  for (const mode of ['date', 'datetime', 'time']) {
    const p = paint(view(input('dateInput', { label: 'When', mode })));
    const field = p.el('/i').querySelector('input') as HTMLInputElement;
    assert.ok(field.classList.contains('oad-input') && field.classList.contains('oad-c-date'), mode);
  }
});

test('dateInput: native fields by mode; a date and time is shown in the person’s time zone and sent in UTC', async () => {
  const p = paint(view(input('dateInput', { label: 'Leaving', min: '2026-01-01' })), { timeZone: 'America/New_York' });
  const field = p.el('/i').querySelector('input') as HTMLInputElement;
  assert.equal(field.getAttribute('type'), 'date');
  assert.equal(field.getAttribute('min'), '2026-01-01');
  field.value = '2026-03-01';
  fire(p.window, field, 'change');
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: '2026-03-01' });
  p.session.push(view(input('dateInput', { label: 'Meeting', mode: 'datetime', value: '2026-03-01T14:30:00Z' })));
  await settle();
  assert.equal(field.getAttribute('type'), 'datetime-local');
  assert.equal(field.value, '2026-03-01T09:30');
  assert.match(p.el('/i').textContent ?? '', /America\/New_York/);
  field.value = '2026-07-04T09:00';
  fire(p.window, field, 'change');
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: '2026-07-04T13:00:00Z' });
  p.session.push(view(input('dateInput', { label: 'At', mode: 'time', value: '07:15' })));
  await settle();
  assert.equal(field.getAttribute('type'), 'time');
  field.value = '';
  fire(p.window, field, 'change');
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: null });
  await p.close();
});

test('toggle: a switch with its state in words; a refused change goes back to the tree’s value', async () => {
  const p = paint(view(input('toggle', { label: 'Book flights', value: false })));
  const box = p.el('/i').querySelector('input') as HTMLInputElement;
  assert.equal(box.getAttribute('role'), 'switch');
  assert.equal(box.getAttribute('type'), 'checkbox');
  assert.equal(p.el('/i').localName, 'label');
  assert.equal(p.el('/i').getAttribute('for'), box.id);
  assert.match(p.el('/i').textContent ?? '', /^Book flights/);
  p.session.reply = () => ({ ok: false, error: { code: 'action.forbidden', message: 'No.' } });
  box.checked = true;
  fire(p.window, box, 'change');
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'input', key: '/i', prop: 'value', value: true }]);
  assert.equal(box.checked, false);
  assert.match(p.el('/i').textContent ?? '', /Off/);
  await p.close();
});

test('choice: radios for a few options, a drop-down for more; values are sent as given', async () => {
  const few = [{ value: 'a', label: 'Apple' }, { value: 'b', label: 'Banana', description: 'Yellow' }];
  const p = paint(view(input('choice', { label: 'Fruit', options: few, value: 'a' })));
  const group = p.el('/i').querySelector('fieldset') as HTMLElement;
  assert.equal(group.getAttribute('role'), 'radiogroup');
  assert.equal(group.querySelector('legend')?.textContent, 'Fruit');
  const radios = Array.from(group.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
  assert.deepEqual(radios.map((r) => r.checked), [true, false]);
  radios[1]!.checked = true;
  fire(p.window, radios[1]!, 'change');
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 'b' });
  const many = ['one', 'two', 'three', 'four', 'five', 'six'].map((v) => ({ value: v, label: v.toUpperCase() }));
  p.session.push(view(input('choice', { label: 'Number', options: many, value: null })));
  await settle();
  const select = p.el('/i').querySelector('select') as HTMLSelectElement;
  assert.equal(labelOf(p.el('/i'), select), 'Number');
  assert.equal(select.options.length, 7);
  select.value = 'four';
  fire(p.window, select, 'change');
  select.value = '';
  fire(p.window, select, 'change');
  await settle();
  assert.deepEqual(p.session.requests.slice(-2).map((c) => c.value), ['four', null]);
  await p.close();
});

test('multiChoice: checkboxes; the picked values are sent in the order of the options', async () => {
  const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }];
  const p = paint(view(input('multiChoice', { label: 'Letters', options, value: ['c'] })));
  const boxes = Array.from(p.el('/i').querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
  assert.deepEqual(boxes.map((b) => b.checked), [false, false, true]);
  boxes[0]!.checked = true;
  fire(p.window, boxes[0]!, 'change');
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'input', key: '/i', prop: 'value', value: ['a', 'c'] }]);
  await p.close();
});

test('choice and multiChoice: options whose values are numbers or yes and no are shown, marked as picked and sent as they are', async () => {
  const periods = [{ value: 3, label: '3 months' }, { value: 6, label: '6 months' }, { value: 12, label: '12 months' }];
  const p = paint(view(input('choice', { label: 'Period', options: periods, value: 6 })));
  const radios = Array.from(p.el('/i').querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
  assert.deepEqual(radios.map((r) => r.checked), [false, true, false], 'every option is offered and the picked one is marked');
  radios[2]!.checked = true;
  fire(p.window, radios[2]!, 'change');
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 12 }, 'a number is sent as a number');

  // Text "3" and the number 3 are two options; an option without a label shows its value.
  const mixed = [{ value: '3', label: 'Text three' }, { value: 3, label: 'Number three' }, { value: true, label: 'Yes' }, { value: false, label: 'No' }, { value: 5 }];
  p.session.push(view(input('choice', { label: 'Mixed', options: mixed, value: false })));
  await settle();
  const select = p.el('/i').querySelector('select') as HTMLSelectElement;
  const offered = Array.from(select.options);
  assert.deepEqual(offered.map((o) => o.textContent), ['None', 'Text three', 'Number three', 'Yes', 'No', '5']);
  assert.equal(offered.find((o) => o.value === select.value)?.textContent, 'No', 'the picked option is shown, also when it is false');
  for (const words of ['Number three', 'Text three', 'Yes', 'No', '5']) {
    select.value = offered.find((o) => o.textContent === words)!.value;
    fire(p.window, select, 'change');
  }
  await settle();
  assert.deepEqual(p.session.requests.slice(-5).map((c) => c.value), [3, '3', true, false, 5]);
  await p.close();

  const days = [{ value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' }];
  const q = paint(view(input('multiChoice', { label: 'Days', options: days, value: [3] })));
  const boxes = Array.from(q.el('/i').querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
  assert.deepEqual(boxes.map((b) => b.checked), [false, false, true]);
  boxes[0]!.checked = true;
  fire(q.window, boxes[0]!, 'change');
  await settle();
  assert.deepEqual(q.session.requests, [{ kind: 'input', key: '/i', prop: 'value', value: [1, 3] }]);
  await q.close();
});

test('slider: a native range with a formatted value; moving it is sent at a pace and at once on release', async () => {
  const p = paint(view(input('slider', { label: 'Seconds', min: 30, max: 180, step: 15, value: 90 })));
  const range = p.el('/i').querySelector('input[type="range"]') as HTMLInputElement;
  assert.equal(range.getAttribute('min'), '30');
  assert.equal(range.getAttribute('max'), '180');
  assert.equal(range.getAttribute('step'), '15');
  assert.equal(labelOf(p.el('/i'), range), 'Seconds');
  range.value = '105';
  fire(p.window, range, 'input');
  range.value = '120';
  fire(p.window, range, 'input');
  fire(p.window, range, 'change');
  assert.equal(p.el('/i').querySelector('output')?.textContent, '120');
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'input', key: '/i', prop: 'value', value: 120 }]);
  await p.close();
});

test('fileInput: chosen files become host references through files.add; files can be removed; without add only removal', async () => {
  const added: File[][] = [];
  const files = {
    url: () => undefined,
    add: async (list: File[]) => {
      added.push(list);
      return [{ id: 'f2', name: 'b.png', mediaType: 'image/png', size: 2048, uri: 'oad-file:f2' }];
    },
  };
  const current = [{ id: 'f1', name: 'a.png', mediaType: 'image/png', size: 10 }];
  const p = paint(view(input('fileInput', { label: 'Photos', multiple: true, accept: ['image'], capture: 'camera', value: current })), { files });
  const picker = p.el('/i').querySelector('input[type="file"]') as HTMLInputElement;
  assert.equal(picker.getAttribute('accept'), 'image/*');
  assert.equal(picker.getAttribute('capture'), 'environment');
  assert.equal(picker.hasAttribute('multiple'), true);
  const button = p.el('/i').querySelector('button.oad-c-file-button') as HTMLButtonElement;
  assert.equal(button.disabled, false);
  assert.match(p.el('/i').textContent ?? '', /a\.png/);
  const file = new p.window.File(['x'], 'b.png', { type: 'image/png' }) as unknown as File;
  Object.defineProperty(picker, 'files', { value: [file], configurable: true });
  fire(p.window, picker, 'change');
  await settle();
  assert.equal(added.length, 1);
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: [...current, { id: 'f2', name: 'b.png', mediaType: 'image/png', size: 2048, uri: 'oad-file:f2' }] });
  (p.el('/i').querySelector('.oad-c-file button') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: [] });
  await p.close();
  const q = paint(view(input('fileInput', { label: 'Photos', value: current })));
  assert.equal((q.el('/i').querySelector('button.oad-c-file-button') as HTMLButtonElement).disabled, true);
  assert.match(q.el('/i').textContent ?? '', /cannot take new files/);
  assert.equal((q.el('/i').querySelector('.oad-c-file button') as HTMLButtonElement).disabled, false);
  await q.close();
});

test("fileInput: a failed add shows the words for the person it carries, cleaned, as text; without any, one sentence", async () => {
  const cases: [unknown, string][] = [
    [Object.assign(new Error('x'), { words: 'The file could not be added: <b>files</b> you chose\u0007 earlier\u202e were not used yet (8 waiting).' }), 'The file could not be added: <b>files</b> you chose earlier were not used yet (8 waiting).'],
    [new Error('Failed to fetch'), 'The chosen files could not be added.'],
    [Object.assign(new Error('x'), { words: '  \u0000 ' }), 'The chosen files could not be added.'],
    [{ words: 42 }, 'The chosen files could not be added.'],
  ];
  for (const [failure, shown] of cases) {
    const files = { url: () => undefined, add: async () => Promise.reject(failure) };
    const p = paint(view(input('fileInput', { label: 'Photos', value: [] })), { files });
    const picker = p.el('/i').querySelector('input[type="file"]') as HTMLInputElement;
    const file = new p.window.File(['x'], 'b.png', { type: 'image/png' }) as unknown as File;
    Object.defineProperty(picker, 'files', { value: [file], configurable: true });
    fire(p.window, picker, 'change');
    await settle();
    const message = p.qa('.oad-surface-message').map((m) => m.textContent ?? '').join('|');
    assert.ok(message.includes(shown), `${message} shows ${shown}`);
    assert.equal(p.qa('.oad-surface-message b').length, 0, 'markup stays text');
    await p.close();
  }
});

test('form: submit and cancel; Enter submits after the waiting text; an invalid form shows why and keeps focus there', async () => {
  const field = node('textInput', { label: 'Name' }, { key: '/f/0', events: ['change'], writable, problems: [{ code: 'required', message: 'Enter a value.' }] });
  const form = (display: Record<string, unknown>) => view(node('form', { label: 'Profile', submitLabel: 'Save', cancelLabel: 'Back out' }, { key: '/f', events: ['submit', 'cancel'], display: display as never, children: [field] }));
  const p = paint(form({ valid: false, attempted: false, invalid: ['/f/0'] }));
  const el = p.el('/f');
  assert.equal(el.getAttribute('role'), 'form');
  assert.equal(el.getAttribute('aria-label'), 'Profile');
  assert.equal(p.root.app.querySelectorAll('form').length, 0);
  const text = p.el('/f/0').querySelector('input') as HTMLInputElement;
  type(p.window, text, 'Ada');
  press(p.window, text, 'Enter');
  await settle();
  assert.deepEqual(p.session.requests.map((c) => [c.kind, c.key, c.name ?? c.prop, c.payload ?? c.value]), [
    ['input', '/f/0', 'value', 'Ada'],
    ['event', '/f', 'submit', {}],
  ]);
  (el.querySelector('[data-action="cancel"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'event', key: '/f', name: 'cancel', payload: {} });
  // A refusal because the form is not valid is shown on the inputs, not as an error message.
  p.session.reply = (c) => (c.name === 'submit' ? { ok: false, error: { code: 'action.invalidInput', message: 'some inputs in the form are not acceptable yet' } } : { ok: true });
  (el.querySelector('[data-action="submit"]') as HTMLButtonElement).click();
  await settle();
  p.session.push(form({ valid: false, attempted: true, invalid: ['/f/0'] }));
  await settle();
  assert.equal(p.qa('.oad-surface-message').length, 0);
  const summary = el.querySelector('.oad-c-form-summary') as HTMLElement;
  assert.equal(summary.hidden, false);
  assert.match(summary.textContent ?? '', /1 field needs attention/);
  assert.equal((p.el('/f/0').querySelector('.oad-error') as HTMLElement).hidden, false);
  assert.equal(p.root.activeElement(), text);
  await p.close();
});

test('button: press is sent with an empty payload; emphasis, icon and caution follow the props; disabled sends nothing', async () => {
  const p = paint(view(node('button', { label: 'Delete', emphasis: 'low', destructive: true, icon: 'delete' }, { key: '/b', events: ['press'], handled: ['press'] })));
  const b = p.el('/b') as HTMLButtonElement;
  assert.equal(b.localName, 'button');
  assert.equal(b.getAttribute('type'), 'button');
  assert.equal(b.textContent, 'Delete');
  assert.ok(b.classList.contains('oad-btn--quiet') && b.classList.contains('oad-btn--caution'));
  assert.ok(b.querySelector('svg[data-icon="delete"]'));
  b.click();
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'event', key: '/b', name: 'press', payload: {} }]);
  p.session.push(view(node('button', { label: 'Go', emphasis: 'high' }, { key: '/b', events: ['press'], disabled: true })));
  await settle();
  assert.equal(b.disabled, true);
  assert.ok(b.classList.contains('oad-btn--primary'));
  b.click();
  await settle();
  assert.equal(p.session.requests.length, 1);
  await p.close();
});

test('link: a view link sends activate; an address is a real link that shows where it leads; a script address is never a link', async () => {
  const p = paint(view(node('stack', {}, {
    key: '/',
    children: [
      node('link', { label: 'Details', view: 'details' }, { key: '/v', events: ['activate'], display: { target: 'view' } }),
      node('link', { label: 'Pricing', url: 'https://www.example.com/pricing?x=1' }, { key: '/u', events: ['activate'], display: { target: 'url' } }),
      node('link', { label: 'Write to us', url: 'mailto:help@example.com' }, { key: '/m', events: ['activate'], display: { target: 'url' } }),
      node('link', { label: 'Evil', url: 'javascript:alert(1)' }, { key: '/j', events: ['activate'], display: { target: 'url' } }),
    ],
  })));
  const v = p.el('/v').querySelector('a') as HTMLElement;
  assert.equal(v.getAttribute('role'), 'link');
  assert.equal(v.getAttribute('href'), null);
  v.click();
  press(p.window, v, 'Enter');
  await settle();
  assert.deepEqual(p.session.requests, [{ kind: 'event', key: '/v', name: 'activate', payload: {} }, { kind: 'event', key: '/v', name: 'activate', payload: {} }]);
  const u = p.el('/u').querySelector('a') as HTMLAnchorElement;
  assert.equal(u.getAttribute('href'), 'https://www.example.com/pricing?x=1');
  assert.equal(u.getAttribute('target'), '_blank');
  assert.equal(u.getAttribute('rel'), 'noopener noreferrer');
  assert.match(u.textContent ?? '', /Pricing \(www\.example\.com\)/);
  assert.match(u.textContent ?? '', /leaves the app/);
  assert.match(p.el('/m').textContent ?? '', /email help@example\.com/);
  assert.equal(p.el('/j').querySelector('a[href]'), null);
  assert.match(p.el('/j').textContent ?? '', /not available/);
  await p.close();
});

test('a value the app sets itself makes the input untouched again, so a field cleared after submitting shows no problem', async () => {
  const tree = (value: string | null) => view(input('textInput', { label: 'Item', required: true, value }, { problems: value === null ? [{ code: 'required', message: 'Enter a value.' }] : [] }));
  const p = paint(tree(null));
  const field = p.el('/i').querySelector('input') as HTMLInputElement;
  type(p.window, field, 'Chair');
  fire(p.window, field, 'blur', { bubbles: false });
  await settle();
  p.session.push(tree('Chair'));
  await settle();
  type(p.window, field, '');
  fire(p.window, field, 'blur', { bubbles: false });
  await settle();
  p.session.push(tree(null));
  await settle();
  // The person emptied it: the problem shows.
  assert.equal((p.el('/i').querySelector('.oad-error') as HTMLElement).hidden, false);
  type(p.window, field, 'Desk');
  fire(p.window, field, 'blur', { bubbles: false });
  await settle();
  p.session.push(tree('Desk'));
  await settle();
  // The app clears it after use: no problem until the form tries to submit again.
  p.session.push(tree(null));
  await settle();
  assert.equal(field.value, '');
  assert.equal((p.el('/i').querySelector('.oad-error') as HTMLElement).hidden, true);
  await p.close();
});

test('numberInput and slider send only values on their steps, counting from min', async () => {
  const p = paint(view(input('numberInput', { label: 'Odd', min: 1, max: 10, step: 2, value: 7 })), { locale: 'en-US' });
  const field = p.el('/i').querySelector('input') as HTMLInputElement;
  type(p.window, field, '4');
  await wait(60);
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 5 }, 'rounded to a step counted from min, not from 0');
  p.session.push(view(input('numberInput', { label: 'Odd', min: 1, max: 10, step: 2, value: 9 })));
  await settle();
  press(p.window, field, 'ArrowUp');
  await wait(60);
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 9 }, 'stepping past max stops at the last step inside it');
  p.session.push(view(input('numberInput', { label: 'Fine', min: 0.05, step: 0.1, value: null })));
  await settle();
  type(p.window, field, '0.27');
  await wait(60);
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'input', key: '/i', prop: 'value', value: 0.25 });
  await p.close();

  const s = paint(view(input('slider', { label: 'Seconds', min: 30, max: 180, step: 15, value: 90 })));
  const range = s.el('/i').querySelector('input[type="range"]') as HTMLInputElement;
  range.value = '37';
  fire(s.window, range, 'input');
  fire(s.window, range, 'change');
  await settle();
  assert.deepEqual(s.session.requests, [{ kind: 'input', key: '/i', prop: 'value', value: 30 }]);
  await s.close();
});

// Pressing a button below a field takes focus from it as the press goes down. A problem about the old value shown
// at that moment would push the button down, the press would come up elsewhere, and the button would not be pressed.
for (const kind of ['textInput', 'numberInput'] as const) {
  test(`${kind}: leaving the field while the typed value is on its way shows no problem about the old value; an empty field left with nothing on its way still does`, async () => {
    const typed = kind === 'textInput' ? 'Milk' : '12';
    const sent = kind === 'textInput' ? 'Milk' : 12;
    const tree = (value: string | number | null) => view(input(kind, { label: 'Add to the list', required: true, value }, { problems: value === null ? [{ code: 'required', message: 'Enter a value.' }] : [] }));
    const p = paint(tree(null));
    const answers: (() => void)[] = [];
    p.session.reply = () => new Promise((r) => answers.push(() => r({ ok: true })));
    const field = p.el('/i').querySelector('input') as HTMLInputElement;
    const error = (): HTMLElement => p.el('/i').querySelector('.oad-error') as HTMLElement;
    type(p.window, field, typed);
    fire(p.window, field, 'blur', { bubbles: false });
    assert.deepEqual(p.session.requests, [{ kind: 'input', key: '/i', prop: 'value', value: sent }], 'leaving the field sends what waits');
    assert.equal(error().hidden, true, 'no problem about the empty value while the typed one is on its way');
    assert.equal(field.getAttribute('aria-invalid'), null);
    // The tree that holds the value, then the answer.
    p.session.push(tree(sent));
    await settle();
    assert.equal(error().hidden, true);
    for (const a of answers.splice(0)) a();
    await settle();
    assert.equal(error().hidden, true);
    // Emptied and left, with nothing on its way once answered: the problem shows.
    p.session.reply = () => ({ ok: true });
    type(p.window, field, '');
    fire(p.window, field, 'blur', { bubbles: false });
    await settle();
    p.session.push(tree(null));
    await settle();
    assert.equal(error().hidden, false);
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    await p.close();
  });
}
