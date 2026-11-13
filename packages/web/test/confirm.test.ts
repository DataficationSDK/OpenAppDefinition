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
  const confirm = createConfirm(root, { principal: alice, activationDelayMs: 0 });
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
  const pending = createConfirm(root, { principal: helper, appName: 'Expense filing' })(prompt);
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
  const pending = createConfirm(root, { principal: { ...alice, name: evil }, appName: evil })({ action: evil, description: evil, input: { [evil]: evil, nested: { deep: [evil, { x: evil }] } } });
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.equal(dialog.querySelectorAll('img, script, svg, [onerror]').length, 0);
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
  const declined = loaded.app.invoke('startOver', {}, { principal: alice, surface: 'visual', confirm: createConfirm(root, { principal: alice, activationDelayMs: 0 }) });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  button(root, 'decline').click();
  const r1 = await declined;
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.equal(r1.error.code, 'action.forbidden');
  const approved = loaded.app.invoke('startOver', {}, { principal: alice, surface: 'visual', confirm: createConfirm(root, { principal: alice, activationDelayMs: 0 }) });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  button(root, 'approve').click();
  assert.equal((await approved).ok, true);
  await loaded.app.dispose();
  root.dispose();
  approvals.dispose();
});

test('the approving button ignores activation for a moment after the dialog appears', async () => {
  const root = createHostRoot(d.container);
  let settled = false;
  const pending = createConfirm(root, { activationDelayMs: 60 })(prompt).then((r) => {
    settled = true;
    return r;
  });
  button(root, 'approve').click();
  await ticks();
  assert.equal(settled, false);
  await new Promise((r) => setTimeout(r, 80));
  button(root, 'approve').click();
  assert.equal(await pending, true);
  root.dispose();
});

test('who is asking comes from the prompt first, and from the option when the prompt does not say', async () => {
  const root = createHostRoot(d.container);
  const fromPrompt = createConfirm(root, { principal: alice })({ ...prompt, principal: helper });
  let dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.textContent ?? '', /Helper, an agent acting for Alice/);
  key(d.window, dialog, 'Escape');
  assert.equal(await fromPrompt, false);
  const fromOption = createConfirm(root, { principal: helper })(prompt);
  dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.textContent ?? '', /Helper, an agent acting for Alice/);
  key(d.window, dialog, 'Escape');
  assert.equal(await fromOption, false);
  const malformed = createConfirm(root, { principal: alice })({ ...prompt, principal: 'someone' as never });
  dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.textContent ?? '', /Alice \(a person\)/);
  key(d.window, dialog, 'Escape');
  assert.equal(await malformed, false);
  root.dispose();
});
