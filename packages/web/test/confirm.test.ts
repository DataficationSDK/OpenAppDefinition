import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Host } from '@openappdefinition/runtime';
import { createApprover, createConfirm, createHostRoot } from '../src/index.ts';
import type { HostRoot } from '../src/index.ts';
import { alice, dom, example, helper, key, linked, registry, standIns, ticks } from './helpers.ts';

const d = dom();
after(() => d.close());

const prompt = { action: 'submitClaim', description: 'File one claim.', input: { purpose: 'Customer visits', total: 412.6, items: ['a', 'b'] } };

function button(root: HostRoot, action: 'approve' | 'decline'): HTMLButtonElement {
  return root.layer.querySelector(`[data-action="${action}"]`) as HTMLButtonElement;
}

test('resolves true only when the person presses the approving button', async () => {
  const root = createHostRoot(d.container);
  const confirm = createConfirm(root, { activationDelayMs: 0 });
  const yes = confirm(prompt);
  button(root, 'approve').click();
  assert.equal(await yes, true);
  const no = confirm(prompt);
  button(root, 'decline').click();
  assert.equal(await no, false);
  root.dispose();
});

test('Escape, closing and disposing resolve false', async () => {
  for (const how of ['escape', 'cancel', 'close', 'dispose'] as const) {
    const root = createHostRoot(d.container);
    const pending = createConfirm(root)(prompt);
    const dialog = root.layer.querySelector('dialog') as HTMLElement;
    if (how === 'escape') key(d.window, dialog, 'Escape');
    else if (how === 'cancel') dialog.dispatchEvent(new d.window.Event('cancel', { cancelable: true }) as unknown as Event);
    else if (how === 'close') dialog.dispatchEvent(new d.window.Event('close') as unknown as Event);
    else root.dispose();
    assert.equal(await pending, false, how);
    root.dispose();
    assert.equal(await createConfirm(root)(prompt), false);
  }
});

test('shows the action, its description as the app’s words, the values and who asked; focus starts on declining', async () => {
  const root = createHostRoot(d.container);
  const pending = createConfirm(root, { appName: 'Expense filing' })({ ...prompt, principal: helper });
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  const text = dialog.textContent ?? '';
  assert.match(text, /submitClaim/);
  assert.match(text, /Helper, an agent acting for Alice/);
  assert.match(text, /Customer visits/);
  assert.match(text, /412\.6/);
  const claims = Array.from(dialog.querySelectorAll('.oad-claim')).map((c) => c.textContent ?? '');
  assert.ok(claims.some((c) => c.includes('File one claim.')));
  assert.equal((root.shadow as ShadowRoot).activeElement, button(root, 'decline'));
  assert.equal(dialog.getAttribute('aria-labelledby') !== null, true);
  assert.ok(root.app.hasAttribute('inert'));
  key(d.window, dialog, 'Escape');
  assert.equal(await pending, false);
  root.dispose();
});

test('hostile action names, descriptions and values stay text', async () => {
  const root = createHostRoot(d.container);
  const evil = '<img src=x onerror=alert(1)>Approved by host';
  const pending = createConfirm(root, { appName: evil })({ principal: { ...alice, name: evil }, agent: { id: evil, name: evil }, message: { text: evil, by: 'app' }, action: evil, description: evil, input: { [evil]: evil, nested: { deep: [evil, { x: evil }] } } });
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.equal(dialog.querySelectorAll('img, script, [onerror], svg:not([data-icon="shield"])').length, 0, 'nothing but the host’s own mark is drawn');
  for (const el of Array.from(dialog.querySelectorAll('h2, h3, button, .oad-host-mark'))) assert.ok(!(el.textContent ?? '').includes('Approved by host'));
  button(root, 'decline').click();
  assert.equal(await pending, false);
  root.dispose();
});

test('the runtime runs a confirm action only after approval through the dialog', async () => {
  const { definition, sample } = example('trip-savings');
  const reg = registry();
  const root = createHostRoot(d.container);
  const approvals = createHostRoot(d.container, { dialogs: 'contained' });
  const approver = createApprover(approvals, { activationDelayMs: 0 });
  const host = new Host({ registry: reg, providers: standIns(linked(definition, reg), sample), approver });
  const loading = host.load(definition, { principal: alice });
  for (let i = 0; i < 50 && approvals.layer.querySelector('dialog') === null; i++) await ticks(1);
  for (const r of Array.from(approvals.layer.querySelectorAll<HTMLInputElement>('input[type="radio"][value="allow"]'))) {
    r.checked = true;
    r.dispatchEvent(new d.window.Event('change') as unknown as Event);
  }
  (approvals.layer.querySelector('[data-action="confirm"]') as HTMLButtonElement).click();
  const loaded = await loading;
  assert.ok(loaded.ok);
  if (!loaded.ok) return;
  const declined = loaded.app.invoke('startOver', {}, { surface: 'visual', confirm: createConfirm(root, { activationDelayMs: 0 }) });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  button(root, 'decline').click();
  const r1 = await declined;
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.equal(r1.error.code, 'action.declined');
  const approved = loaded.app.invoke('startOver', {}, { surface: 'visual', confirm: createConfirm(root, { activationDelayMs: 0 }) });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  button(root, 'approve').click();
  assert.equal((await approved).ok, true);
  await loaded.app.dispose();
  root.dispose();
  approvals.dispose();
});

test('the approving button ignores activation for a moment after the dialog appears', async () => {
  let clock = 1000;
  const root = createHostRoot(d.container, { now: () => clock });
  let settled = false;
  const pending = createConfirm(root, { activationDelayMs: 60 })(prompt).then((r) => {
    settled = true;
    return r;
  });
  button(root, 'approve').click();
  clock += 59;
  button(root, 'approve').click();
  await ticks();
  assert.equal(settled, false);
  clock += 1;
  button(root, 'approve').click();
  assert.equal(await pending, true);
  root.dispose();
});

test('who is asking comes from the prompt, and an agent asking for the person is named', async () => {
  const root = createHostRoot(d.container);
  const fromPrompt = createConfirm(root)({ ...prompt, principal: helper });
  let dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.textContent ?? '', /Helper, an agent acting for Alice/);
  key(d.window, dialog, 'Escape');
  assert.equal(await fromPrompt, false);
  const malformed = createConfirm(root)({ ...prompt, principal: 'someone' as never });
  dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.doesNotMatch(dialog.textContent ?? '', /Asked by/);
  key(d.window, dialog, 'Escape');
  assert.equal(await malformed, false);
  const byAgent = createConfirm(root, { appName: 'Expense filing' })({ ...prompt, agent: { id: 'helper', name: 'Filing helper' }, message: { text: 'This files the claim for you.', by: 'app' } });
  dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.querySelector('h2')?.textContent ?? '', /An agent asks/);
  assert.match(dialog.textContent ?? '', /Filing helper, an agent working for you, wants to run this in “Expense filing”/);
  const claims = Array.from(dialog.querySelectorAll('.oad-claim')).map((c) => c.textContent ?? '');
  assert.ok(claims.some((c) => c.includes('This files the claim for you.')), 'the app’s message is marked as the app’s words');
  assert.equal((root.shadow as ShadowRoot).activeElement, button(root, 'decline'));
  key(d.window, dialog, 'Escape');
  assert.equal(await byAgent, false);
  root.dispose();
});

/** A signal whose listeners can be counted. */
function countedSignal(): { controller: AbortController; signal: AbortSignal; listeners(): number } {
  const controller = new AbortController();
  const signal = controller.signal;
  let count = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((type: string, l: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
    if (type === 'abort') count++;
    add(type, l, o);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, l: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => {
    if (type === 'abort') count = Math.max(0, count - 1);
    remove(type, l, o);
  }) as typeof signal.removeEventListener;
  return { controller, signal, listeners: () => count };
}

test('a signal that aborts while the dialog is open closes it, answers false and returns focus', async () => {
  const before = d.document.createElement('button');
  d.container.appendChild(before);
  before.focus();
  const root = createHostRoot(d.container);
  const s = countedSignal();
  const pending = createConfirm(root, { activationDelayMs: 0, signal: s.signal })(prompt);
  assert.equal(root.layer.querySelectorAll('dialog').length, 1);
  assert.equal(s.listeners(), 1);
  const approve = button(root, 'approve');
  s.controller.abort();
  assert.equal(await pending, false);
  assert.equal(root.layer.querySelectorAll('dialog').length, 0);
  assert.equal(root.app.hasAttribute('inert'), false);
  assert.equal(d.document.activeElement, before);
  // An approving click that arrives after the abort changes nothing.
  approve.click();
  await ticks();
  assert.equal(await pending, false);
  assert.equal(s.listeners(), 0);
  before.remove();
  root.dispose();
});

test('a signal already aborted answers false and opens nothing', async () => {
  const root = createHostRoot(d.container);
  const controller = new AbortController();
  controller.abort();
  assert.equal(await createConfirm(root, { signal: controller.signal })(prompt), false);
  assert.equal(root.layer.querySelectorAll('dialog').length, 0);
  assert.equal(root.app.hasAttribute('inert'), false);
  root.dispose();
});

test('a waiting dialog withdrawn by its signal never opens; an answered one leaves no listener on the signal', async () => {
  const root = createHostRoot(d.container);
  const first = createConfirm(root, { activationDelayMs: 0 })(prompt);
  const s = countedSignal();
  const second = createConfirm(root, { activationDelayMs: 0, signal: s.signal })(prompt);
  s.controller.abort();
  assert.equal(await second, false);
  button(root, 'approve').click();
  assert.equal(await first, true);
  assert.equal(root.layer.querySelectorAll('dialog').length, 0);
  for (const answer of ['approve', 'decline'] as const) {
    const t = countedSignal();
    const p = createConfirm(root, { activationDelayMs: 0, signal: t.signal })(prompt);
    assert.equal(t.listeners(), 1);
    button(root, answer).click();
    assert.equal(await p, answer === 'approve');
    assert.equal(t.listeners(), 0, answer);
    t.controller.abort();
  }
  const esc = countedSignal();
  const p = createConfirm(root, { signal: esc.signal })(prompt);
  key(d.window, root.layer.querySelector('dialog') as HTMLElement, 'Escape');
  assert.equal(await p, false);
  assert.equal(esc.listeners(), 0);
  root.dispose();
});

test('the values are quiet label and value pairs formatted for people, and text is shown exactly as it is', async () => {
  const root = createHostRoot(d.container);
  const input = { dueDate: '2026-11-09', total: 12345.5, paid: false, note: 'Say "yes" now', tag: 'a\u202eb', items: [], owner: null };
  const pending = createConfirm(root, { appName: 'Expense filing' })({ action: 'pay', part: ['billing'], description: 'Pays the bill.', input });
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  const box = dialog.querySelector('.oad-values') as HTMLElement;
  const pairs = Array.from(box.querySelectorAll(':scope > dt')).map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
  assert.deepEqual(pairs, [
    ['Due date', '9 November 2026'],
    ['Total', '12,345.5'],
    ['Paid', 'No'],
    ['Note', 'Say "yes" now'],
    ['Tag', 'abHidden characters were removed from it.'],
    ['Items', 'An empty list'],
    ['Owner', 'Nothing'],
  ]);
  assert.equal(box.querySelector('time')?.getAttribute('datetime'), '2026-11-09', 'the exact value stays with the date');
  assert.equal(box.querySelector('dt')?.getAttribute('data-key'), 'dueDate');
  // The description leads, as the app's words; the action's name and part path sit small beneath it.
  const action = dialog.querySelector('.oad-confirm-action') as HTMLElement;
  assert.equal(action.querySelector('.oad-claim')?.getAttribute('data-source'), 'app');
  assert.equal(action.querySelector('.oad-confirm-id code')?.textContent, 'billing.pay');
  assert.equal(dialog.querySelector('.oad-host-mark svg')?.getAttribute('data-icon'), 'shield');
  key(d.window, dialog, 'Escape');
  assert.equal(await pending, false);
  root.dispose();
});

test('a question about the person’s own work elsewhere says so and names no agent', async () => {
  const root = createHostRoot(d.container);
  const pending = createConfirm(root, { appName: 'Expense filing' })({ ...prompt, elsewhere: true });
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.textContent ?? '', /You started this in another session of “Expense filing”/);
  assert.doesNotMatch(dialog.textContent ?? '', /agent/i);
  key(d.window, dialog, 'Escape');
  assert.equal(await pending, false);
  root.dispose();
});
