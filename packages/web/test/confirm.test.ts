import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Definition } from '@openappdefinition/core';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { Approver, Decision } from '@openappdefinition/runtime';
import { createSession } from '@openappdefinition/view';
import type { ResolvedSurface } from '@openappdefinition/view';
import { NOT_CONFIRMED_WORDS, createApprover, createConfirm, createHostRoot, createShell, elements, exactText, mount, valuesBox, webControls } from '../src/index.ts';
import type { HostRoot, Shell } from '../src/index.ts';
import { alice, dom, example, helper, key, linked, loadFor, registry, askedProviders, sampleProviders, ticks } from './helpers.ts';
import { ScriptedSession, node, question, settle, view } from './paint-helpers.ts';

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

test('the runtime runs a confirm action only after approval through the dialog', async (t) => {
  const { definition, sample } = example('trip-savings');
  const reg = registry();
  const root = createHostRoot(d.container);
  const approvals = createHostRoot(d.container, { dialogs: 'contained' });
  const approver = createApprover(approvals, { activationDelayMs: 0 });
  const host = new Host({ registry: reg, providers: askedProviders(sampleProviders(linked(definition, reg), sample)), approver });
  const loading = loadFor(t, host, definition, { principal: alice });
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

// ---------------------------------------------------------------- a declined confirmation in the page

/** An app with one button whose action asks first, and refuses once there is nothing left to clear. */
const CLEARING = {
  oad: '0.2',
  id: 'com.example.clearing',
  version: '1.0.0',
  meta: { name: 'Clearing', description: 'Clears a board after asking.' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  state: { cleared: { type: 'boolean', initial: false } },
  actions: {
    clearLayer: {
      description: 'Clears the board.',
      require: [{ that: 'state.cleared == false', message: 'There is nothing left to clear.' }],
      confirm: true,
      steps: [{ set: 'state.cleared', to: true }],
    },
  },
  surfaces: { visual: { start: 'home', views: { home: { title: 'Board', body: { control: 'core:stack', children: [{ control: 'core:button', id: 'clear', props: { label: 'Clear layer' }, on: { press: { run: 'clearLayer' } } }] } } } } },
};

const allowAll: Approver = {
  async decide(requests) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

interface Clearing {
  shell: Shell;
  clock: ManualClock;
  errors: { code: string; message: string }[];
  clear(): HTMLButtonElement;
  cleared(): unknown;
  until(what: () => boolean): Promise<void>;
  /** Everything the page says: the app region, the host layer and what is announced. */
  said(): string;
  close(): Promise<void>;
}

async function clearing(opts: { dialog?: boolean; onError?: boolean; timeoutMs?: number } = {}): Promise<Clearing> {
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  const host = new Host({ registry: registry(), approver: allowAll, clock, random: new SeededRandom(3), storage: new MemoryStorage(), controls: webControls, ...(opts.timeoutMs === undefined ? {} : { confirmTimeoutMs: opts.timeoutMs }) });
  const loaded = await host.load(CLEARING as unknown as Definition, { principal: alice });
  if (!loaded.ok) throw new Error(loaded.error.message);
  const app = loaded.app;
  await app.open('visual');
  await app.settled();
  const w = dom();
  const shell = createShell(w.container, { mode: 'light', app: { name: 'Clearing' }, activationDelayMs: 0 });
  const session = createSession(app, { controls: webControls, ...(opts.dialog === true ? { confirm: createConfirm(shell.root, { activationDelayMs: 0 }) } : {}) });
  await session.settled();
  const errors: { code: string; message: string }[] = [];
  shell.connect(session, undefined, { inputDelayMs: 0, activationDelayMs: 0, onRenderError: () => {}, ...(opts.onError === true ? { onError: (e: { code: string; message: string }) => errors.push(e) } : {}) });
  await settle();
  const root = shell.root;
  return {
    shell,
    clock,
    errors,
    clear: () => Array.from(root.element.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === 'Clear layer') as HTMLButtonElement,
    cleared: () => (app.snapshot().state as Record<string, unknown>)["cleared"],
    until: async (what) => {
      for (let i = 0; i < 100 && !what(); i++) await settle(1);
      assert.ok(what(), 'the page got there');
    },
    said: () => `${root.element.textContent ?? ''} ${root.layer.textContent ?? ''}`,
    close: async () => {
      shell.dispose();
      await session.dispose();
      await app.dispose();
      await w.close();
    },
  };
}

const activeIn = (shell: Shell): Element | null => (shell.root.shadow as ShadowRoot).activeElement;

test('a question in place the person answers no to: nothing is shown or passed on, and focus goes back to the control that asked', async () => {
  for (const onError of [false, true]) {
    const t = await clearing({ onError });
    const root = t.shell.root;
    t.clear().click();
    await t.until(() => root.element.querySelector('.oad-ask') !== null);
    (root.element.querySelector('.oad-ask [data-action="cancel"]') as HTMLButtonElement).click();
    await t.until(() => root.element.querySelector('.oad-ask') === null);
    await settle();
    assert.equal(t.cleared(), false);
    assert.equal(root.element.querySelectorAll('.oad-surface-message').length, 0, 'no message at the top');
    assert.equal(root.element.querySelectorAll('.oad-node-error').length, 0, 'no note under the control');
    assert.equal(root.element.querySelector('.oad-surface-live')?.textContent ?? '', '', 'nothing is announced');
    assert.deepEqual(t.errors, [], 'nothing is passed to onError');
    assert.doesNotMatch(t.said(), /clearLayer|not confirmed|did not work/i);
    assert.equal(activeIn(t.shell), t.clear(), 'focus is back on the control that asked');
    await t.close();
  }
});

test('a confirmation dialog the person answers no to: nothing is shown or passed on, and focus goes back to the control that asked', async () => {
  for (const onError of [false, true]) {
    const t = await clearing({ dialog: true, onError });
    const root = t.shell.root;
    t.clear().focus();
    t.clear().click();
    await t.until(() => root.layer.querySelector('dialog [data-action="decline"]') !== null);
    (root.layer.querySelector('dialog [data-action="decline"]') as HTMLButtonElement).click();
    await t.until(() => root.layer.querySelector('dialog') === null || !(root.layer.querySelector('dialog') as HTMLDialogElement).open);
    for (let i = 0; i < 10; i++) await settle(1);
    assert.equal(t.cleared(), false);
    assert.equal(root.element.querySelectorAll('.oad-surface-message').length, 0, 'no message at the top');
    assert.equal(root.element.querySelectorAll('.oad-node-error').length, 0, 'no note under the control');
    assert.equal(root.element.querySelector('.oad-surface-live')?.textContent ?? '', '', 'nothing is announced');
    assert.deepEqual(t.errors, [], 'nothing is passed to onError');
    assert.doesNotMatch(t.said(), /clearLayer|not confirmed|did not work/i);
    assert.equal(activeIn(t.shell), t.clear(), 'focus is back on the control that asked');
    await t.close();
  }
});

test('a confirmation that ends unconfirmed without a no on this page is said once, quietly, in the page’s own words', async () => {
  for (const onError of [false, true]) {
    const t = await clearing({ onError, timeoutMs: 1000 });
    const root = t.shell.root;
    t.clear().click();
    await t.until(() => root.element.querySelector('.oad-ask') !== null);
    // Nobody answers: the runtime stops waiting.
    t.clock.advance(1001);
    await t.until(() => root.element.querySelector('.oad-surface-unconfirmed') !== null);
    await settle();
    assert.equal(root.element.querySelector('.oad-ask'), null, 'the question is gone');
    const lines = Array.from(root.element.querySelectorAll('.oad-surface-message'));
    assert.equal(lines.length, 1, 'said once');
    const line = lines[0] as HTMLElement;
    assert.equal(line.textContent?.replace('From this computer: ', '').trim(), NOT_CONFIRMED_WORDS);
    assert.equal(line.classList.contains('oad-notice--danger'), false, 'not styled as a failure');
    assert.equal(line.getAttribute('data-by'), 'host');
    assert.equal(root.element.querySelectorAll('.oad-node-error').length, 0, 'not repeated under the control');
    assert.deepEqual(t.errors, [], 'not passed on as a failure');
    assert.doesNotMatch(t.said(), /clearLayer|did not work/);
    await t.close();
  }
});

test('another failure of the same action still shows as a failure, at the top and under the control', async () => {
  for (const onError of [false, true]) {
    const t = await clearing({ onError });
    const root = t.shell.root;
    t.clear().click();
    await t.until(() => root.element.querySelector('.oad-ask [data-action="confirm"]') !== null);
    (root.element.querySelector('.oad-ask [data-action="confirm"]') as HTMLButtonElement).click();
    await t.until(() => t.cleared() === true);
    await settle();
    t.clear().click();
    await t.until(() => root.element.querySelector('.oad-node-error') !== null);
    await settle();
    assert.match(root.element.querySelector('.oad-node-error')?.textContent ?? '', /There is nothing left to clear\./);
    if (onError) {
      assert.equal(t.errors.length, 1);
      assert.match(t.errors[0]?.message ?? '', /There is nothing left to clear\./);
      assert.equal(root.element.querySelectorAll('.oad-surface-message').length, 0);
    } else {
      const top = root.element.querySelector('.oad-surface-message') as HTMLElement;
      assert.ok(top.classList.contains('oad-notice--danger'));
      assert.match(top.textContent ?? '', /^!That did not work\. There is nothing left to clear\.$/);
    }
    await t.close();
  }
});

test('the painter on its own: a no on this page clears the decline it ends in, by the code the result carries and only for the event that asked', async () => {
  const errors: { code: string; message: string }[] = [];
  const w = dom();
  const root = createHostRoot(w.container, { mode: 'light' });
  const tree = (extra: Partial<ResolvedSurface> = {}, error: unknown = null): ResolvedSurface =>
    view(node('stack', {}, { key: '1:/', children: [node('button', { label: 'Clear layer' }, { key: '1:/b', events: ['press'], handled: ['press'], error: error as never }), node('button', { label: 'Other' }, { key: '1:/o', events: ['press'], handled: ['press'] })] }), extra);
  const session = new ScriptedSession(tree());
  const results: ((r: unknown) => void)[] = [];
  session.reply = (c) => (c.kind === 'event' ? new Promise((resolve) => results.push(resolve as never)) : { ok: true });
  const mounted = mount(session, root, { activationDelayMs: 0, inputDelayMs: 0, onRenderError: () => {}, onError: (e) => errors.push(e) });
  const declined = { code: 'action.declined', message: 'clearLayer was not confirmed' };
  const button = (key: string): HTMLButtonElement => root.app.querySelector(`[data-oad-key="${key}"]`) as HTMLButtonElement;
  // Asked in place and answered no here.
  button('1:/b').click();
  session.push(tree({ questions: [question('q1', '1:/b', { action: 'clearLayer' })] }));
  await settle();
  (root.app.querySelector('.oad-ask [data-action="cancel"]') as HTMLButtonElement).click();
  session.push(tree({}, { ...declined, by: 'host' }));
  results.shift()?.({ ok: false, error: declined });
  await settle();
  assert.deepEqual(session.requests.map((c) => c.kind), ['event', 'answer']);
  assert.deepEqual(errors, []);
  assert.equal(root.app.querySelectorAll('.oad-node-error, .oad-surface-message').length, 0);
  // The next event of the same control ends declined with no answer from this page: one quiet line, passed to nobody.
  button('1:/b').click();
  session.push(tree({}, { ...declined, by: 'host' }));
  results.shift()?.({ ok: false, error: declined });
  await settle();
  assert.deepEqual(errors, []);
  assert.equal(root.app.querySelectorAll('.oad-node-error').length, 0);
  assert.deepEqual(Array.from(root.app.querySelectorAll('.oad-surface-message')).map((m) => m.getAttribute('data-message')), [NOT_CONFIRMED_WORDS]);
  // Any other failure is passed on with its own words, as before.
  button('1:/b').click();
  results.shift()?.({ ok: false, error: { code: 'action.failed', message: 'The board is locked.' } });
  await settle();
  assert.deepEqual(errors, [{ code: 'action.failed', message: 'The board is locked.' }]);
  mounted.dispose();
  root.dispose();
  await w.close();
});

test('a value to approve shows its digits in its own order: a leading right-to-left mark is removed, and the person is told', () => {
  const e = elements(d.document);
  const phone = '\u200f555 123 4567';
  assert.deepEqual(exactText(phone), { text: '555 123 4567', cleaned: true, shortened: false });
  const box = valuesBox(e, { phone });
  const shown = box.querySelector('.oad-value-text') as HTMLElement;
  assert.equal(shown.textContent, '555 123 4567');
  assert.equal(shown.querySelector('bdi')?.getAttribute('dir'), 'ltr', 'the digits read left to right, group by group as the value has them');
  assert.ok(box.querySelector('[data-cleaned]'), 'the person is told that hidden characters were removed');
  const persian = 'می\u200cخواهم';
  assert.equal(exactText(persian).text, persian, 'a Persian word keeps its non-joiner');
  assert.equal(exactText('\u{1F468}\u200d\u{1F469}').text, '\u{1F468}\u200d\u{1F469}', 'a joined emoji keeps its joiner');
});
