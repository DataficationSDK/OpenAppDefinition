import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { attenuateRequest } from '@openappdefinition/grants';
import type { Decision, GrantRequest } from '@openappdefinition/grants';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest } from '@openappdefinition/runtime';
import { createApprover, createHostRoot, isNarrowing, shorterDurations } from '../src/index.ts';
import type { HostRoot } from '../src/index.ts';
import { alice, app, capRequest, choose, codeRequest, dom, example, helper, key, linked, registry, select, standIns, ticks } from './helpers.ts';

const d = dom();
after(() => d.close());

interface Sheet {
  root: HostRoot;
  dialog: HTMLElement;
  card(key: string): HTMLElement;
  radio(key: string, value: 'allow' | 'deny'): HTMLInputElement;
  button(action: 'confirm' | 'allow-nothing' | 'close'): HTMLButtonElement;
  status(): string;
}

function sheet(root: HostRoot): Sheet {
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.ok(dialog !== null, 'the sheet is open');
  const card = (k: string): HTMLElement => {
    const found = Array.from(dialog.querySelectorAll<HTMLElement>('[data-request]')).find((el) => el.getAttribute('data-request') === k);
    assert.ok(found !== undefined, `card ${k}`);
    return found;
  };
  return {
    root,
    dialog,
    card,
    radio: (k, value) => card(k).querySelector(`input[type="radio"][value="${value}"]`) as HTMLInputElement,
    button: (action) => dialog.querySelector(`[data-action="${action}"]`) as HTMLButtonElement,
    status: () => dialog.querySelector('[role="status"]')?.textContent ?? '',
  };
}

function setup(): { root: HostRoot; approver: ReturnType<typeof createApprover> } {
  const root = createHostRoot(d.container);
  const approver = createApprover(root, { activationDelayMs: 0, describeApp: () => ({ name: 'Test App', description: 'Does tests.' }) });
  return { root, approver };
}

/** Converts a shown request to the grants package's request shape, for checking decisions against it. */
function grantRequest(r: ApprovalRequest): GrantRequest {
  const out: GrantRequest = { reason: r.reason || 'x' };
  if ('code' in r.target) out.code = r.target.code;
  else {
    out.capability = r.target.capability;
    out.scopes = r.target.scopes.map((s) => s.name);
  }
  if (r.where !== undefined) out.where = r.where;
  if (r.rate !== undefined) out.rate = r.rate;
  if (r.duration !== undefined) out.duration = r.duration;
  return out;
}

function assertNeverWidens(requests: ApprovalRequest[], decisions: Record<string, Decision>): void {
  for (const r of requests) {
    const k = [...r.part, r.name].join('.');
    const decision = decisions[k];
    assert.ok(decision !== undefined, `a decision for ${k}`);
    assert.ok(isNarrowing(r, decision), `${k} narrows`);
    // The grants package's own check refuses any widening by throwing.
    attenuateRequest(grantRequest(r), decision);
  }
}

test('approving as asked returns an empty decision per request, keyed by part path and name', async () => {
  const { root, approver } = setup();
  const requests = [capRequest({ name: 'readThings' }), capRequest({ name: 'notify', part: ['savings'], required: false, scopes: [{ name: 'notify.self', sensitivity: 'low' }] })];
  const pending = approver.decide(requests, { app, principal: alice });
  const s = sheet(root);
  s.button('confirm').click();
  const out = await pending;
  assert.deepEqual(out, { readThings: {}, 'savings.notify': {} });
  assertNeverWidens(requests, out);
  root.dispose();
});

test('a high sensitivity request needs its own explicit choice before the sheet is accepted', async () => {
  const { root, approver } = setup();
  const requests = [capRequest({ name: 'low', scopes: [{ name: 'notify.self', sensitivity: 'low' }] }), capRequest({ name: 'bank', scopes: [{ name: 'transactions.read', sensitivity: 'high' }] })];
  let settled = false;
  const pending = approver.decide(requests, { app, principal: alice }).then((r) => {
    settled = true;
    return r;
  });
  const s = sheet(root);
  assert.equal(s.radio('bank', 'allow').checked, false);
  assert.equal(s.radio('bank', 'deny').checked, false);
  assert.equal(s.radio('low', 'allow').checked, true);
  s.button('confirm').click();
  await ticks();
  assert.equal(settled, false, 'nothing is decided without the explicit choice');
  assert.match(s.status(), /needs your own choice/);
  assert.ok(s.card('bank').hasAttribute('data-attention'));
  assert.equal((root.shadow as ShadowRoot).activeElement, s.radio('bank', 'allow'));
  choose(d.window, s.radio('bank', 'allow'));
  s.button('confirm').click();
  assert.deepEqual(await pending, { low: {}, bank: {} });
  root.dispose();
});

test('unknown sensitivity is treated as high', async () => {
  const { root, approver } = setup();
  const pending = approver.decide([capRequest({ name: 'odd', scopes: [{ name: 'x.read', sensitivity: 'extreme' }] })], { app, principal: alice });
  const s = sheet(root);
  assert.equal(s.radio('odd', 'allow').checked, false);
  assert.match(s.card('odd').textContent ?? '', /High sensitivity/);
  choose(d.window, s.radio('odd', 'deny'));
  s.button('confirm').click();
  assert.deepEqual(await pending, { odd: false });
  root.dispose();
});

test('optional requests can be declined one by one', async () => {
  const { root, approver } = setup();
  const requests = [capRequest({ name: 'need' }), capRequest({ name: 'extraA', required: false }), capRequest({ name: 'extraB', required: false })];
  const pending = approver.decide(requests, { app, principal: alice });
  const s = sheet(root);
  choose(d.window, s.radio('extraA', 'deny'));
  assert.equal(s.status(), '');
  s.button('confirm').click();
  const out = await pending;
  assert.deepEqual(out, { need: {}, extraA: false, extraB: {} });
  assertNeverWidens(requests, out);
  root.dispose();
});

test('declining a required request says the app will not open before the person commits', async () => {
  const { root, approver } = setup();
  const pending = approver.decide([capRequest({ name: 'need' }), capRequest({ name: 'extra', required: false })], { app, principal: alice });
  const s = sheet(root);
  const note = s.card('need').querySelector('.oad-notice--danger') as HTMLElement;
  assert.equal(note.hidden, true);
  choose(d.window, s.radio('need', 'deny'));
  assert.equal(note.hidden, false);
  assert.match(note.textContent ?? '', /will not open/);
  assert.match(s.status(), /the app will not open/);
  assert.match(s.button('confirm').textContent ?? '', /will not open/);
  assert.equal(s.button('confirm').classList.contains('oad-btn--primary'), false);
  choose(d.window, s.radio('need', 'allow'));
  assert.equal(note.hidden, true);
  assert.equal(s.button('confirm').textContent, 'Allow selected');
  choose(d.window, s.radio('need', 'deny'));
  s.button('confirm').click();
  assert.deepEqual(await pending, { need: false, extra: {} });
  root.dispose();
});

test('scopes can be left out; leaving out all of them declines', async () => {
  const { root, approver } = setup();
  const scopes = [
    { name: 'records.read', description: 'Read records.', sensitivity: 'medium' },
    { name: 'records.write', description: 'Change records.', sensitivity: 'medium' },
    { name: 'records.delete', description: 'Remove records.', sensitivity: 'medium' },
  ];
  const requests = [capRequest({ name: 'multi', scopes }), capRequest({ name: 'other', scopes, required: false })];
  const pending = approver.decide(requests, { app, principal: alice });
  const s = sheet(root);
  const boxes = Array.from(s.card('multi').querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((b) => b.checked));
  choose(d.window, boxes[2] as HTMLInputElement, false);
  const otherBoxes = Array.from(s.card('other').querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  for (const b of otherBoxes) choose(d.window, b, false);
  assert.match(s.card('other').textContent ?? '', /With nothing ticked/);
  s.button('confirm').click();
  const out = await pending;
  assert.deepEqual(out, { multi: { scopes: ['records.read', 'records.write'] }, other: false });
  assertNeverWidens(requests, out);
  root.dispose();
});

test('a shorter duration can be chosen, and only shorter ones are offered', async () => {
  assert.deepEqual(shorterDurations('P9M'), ['P1D', 'P7D', 'P1M', 'P3M', 'P6M']);
  assert.deepEqual(shorterDurations('P90D'), ['P1D', 'P7D', 'P1M']);
  assert.deepEqual(shorterDurations('P1D'), []);
  assert.deepEqual(shorterDurations(undefined), ['P1D', 'P7D', 'P1M', 'P3M', 'P6M', 'P1Y']);
  const { root, approver } = setup();
  const requests = [capRequest({ name: 'timed', duration: 'P9M', rate: { count: 8, per: 'P1D' }, where: "input.kind == 'savings'" }), capRequest({ name: 'open', required: false })];
  const pending = approver.decide(requests, { app, principal: alice });
  const s = sheet(root);
  const timed = s.card('timed').querySelector('select') as HTMLSelectElement;
  assert.deepEqual(Array.from(timed.options).map((o) => o.value), ['', 'P1D', 'P7D', 'P1M', 'P3M', 'P6M']);
  assert.match(timed.options[0]?.textContent ?? '', /9 months \(as asked\)/);
  select(d.window, timed, 'P1M');
  select(d.window, s.card('open').querySelector('select') as HTMLSelectElement, 'P7D');
  const text = s.card('timed').textContent ?? '';
  assert.match(text, /Up to 8 times a day/);
  assert.match(text, /Asked for 9 months, then it ends/);
  assert.match(text, /Only when/);
  s.button('confirm').click();
  const out = await pending;
  assert.deepEqual(out, { timed: { duration: 'P1M' }, open: { duration: 'P7D' } });
  assertNeverWidens(requests, out);
  root.dispose();
});

test('isNarrowing refuses every way of widening', () => {
  const r = capRequest({ duration: 'P90D', rate: { count: 10, per: 'P1D' }, scopes: [{ name: 'a.read' }, { name: 'a.write' }] });
  assert.equal(isNarrowing(r, false), true);
  assert.equal(isNarrowing(r, {}), true);
  assert.equal(isNarrowing(r, { scopes: ['a.read'] }), true);
  assert.equal(isNarrowing(r, { scopes: ['a.read', 'a.delete'] }), false);
  assert.equal(isNarrowing(r, { scopes: [] }), false);
  assert.equal(isNarrowing(r, { scopes: ['a.read', 'a.read'] }), false);
  assert.equal(isNarrowing(r, { duration: 'P1M' }), true);
  assert.equal(isNarrowing(r, { duration: 'P3M' }), false);
  assert.equal(isNarrowing(r, { duration: 'P91D' }), false);
  assert.equal(isNarrowing(r, { duration: 'forever' }), false);
  assert.equal(isNarrowing(r, { rate: { count: 5, per: 'P1D' } }), true);
  assert.equal(isNarrowing(r, { rate: { count: 11, per: 'P1D' } }), false);
  assert.equal(isNarrowing(r, { rate: { count: 10, per: 'PT12H' } }), false);
  assert.equal(isNarrowing(r, { extra: true } as unknown as Decision), false);
  assert.equal(isNarrowing(r, null as unknown as Decision), false);
  assert.equal(isNarrowing(r, true as unknown as Decision), false);
  assert.equal(isNarrowing(codeRequest(), { scopes: ['x'] }), false);
  assert.equal(isNarrowing(codeRequest(), { where: 'true' }), false);
  assert.equal(isNarrowing(codeRequest({ duration: 'P1D' }), { duration: 'P7D' }), false);
});

test('whatever a person does on the sheet, no decision widens its request', async () => {
  let seed = 7;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let round = 0; round < 25; round++) {
    const { root, approver } = setup();
    const requests = [
      capRequest({ name: 'a', duration: 'P1Y', rate: { count: 5, per: 'P1D' }, scopes: [{ name: 's.one', sensitivity: 'high' }, { name: 's.two' }, { name: 's.three' }] }),
      capRequest({ name: 'b', required: false, duration: 'P90D' }),
      capRequest({ name: 'c', part: ['inner'], scopes: [{ name: 'x.read' }, { name: 'x.write', sensitivity: 'low' }] }),
      codeRequest({ name: 'code', duration: 'P7D', rate: { count: 1, per: 'PT1H' } }),
    ];
    const pending = approver.decide(requests, { app, principal: alice });
    const s = sheet(root);
    for (let step = 0; step < 12; step++) {
      const inputs = Array.from(s.dialog.querySelectorAll<HTMLInputElement>('input'));
      const selects = Array.from(s.dialog.querySelectorAll<HTMLSelectElement>('select'));
      if (rand(3) === 0 && selects.length > 0) {
        const sel = selects[rand(selects.length)] as HTMLSelectElement;
        select(d.window, sel, (sel.options[rand(sel.options.length)] as HTMLOptionElement).value);
      } else {
        const input = inputs[rand(inputs.length)] as HTMLInputElement;
        choose(d.window, input, input.type === 'radio' ? true : !input.checked);
      }
    }
    choose(d.window, s.radio('a', rand(2) === 0 ? 'allow' : 'deny'));
    s.button('confirm').click();
    const out = await pending;
    assert.deepEqual(Object.keys(out).sort(), ['a', 'b', 'code', 'inner.c']);
    assertNeverWidens(requests, out);
    root.dispose();
  }
});

test('a paid or metered provider is disclosed with its terms and needs an explicit choice', async () => {
  const { root, approver } = setup();
  const requests = [
    capRequest({ name: 'paid', provider: { id: 'com.example.files', pricing: { model: 'metered', terms: 'https://files.example.com/pricing' } } }),
    capRequest({ name: 'sneaky', required: false, provider: { id: 'com.example.other', pricing: { model: 'paid', terms: 'javascript:alert(1)' } } }),
    capRequest({ name: 'free', required: false, provider: { id: 'com.example.free', pricing: { model: 'free' } } }),
  ];
  const pending = approver.decide(requests, { app, principal: alice });
  const s = sheet(root);
  const paid = s.card('paid');
  assert.match(paid.textContent ?? '', /Metered: this provider charges/);
  assert.match(paid.textContent ?? '', /com\.example\.files/);
  const link = paid.querySelector('a') as HTMLAnchorElement;
  assert.equal(link.getAttribute('href'), 'https://files.example.com/pricing');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  assert.match(link.textContent ?? '', /files\.example\.com/);
  assert.equal(s.radio('paid', 'allow').checked, false);
  assert.equal(s.card('sneaky').querySelector('a'), null);
  assert.match(s.card('sneaky').textContent ?? '', /No usable terms address/);
  assert.equal(s.radio('free', 'allow').checked, true);
  choose(d.window, s.radio('paid', 'allow'));
  choose(d.window, s.radio('sneaky', 'allow'));
  s.button('confirm').click();
  assert.deepEqual(await pending, { paid: {}, sneaky: {}, free: {} });
  root.dispose();
});

test('a code request says it runs sandboxed code, and an agent cannot approve it', async () => {
  const { root, approver } = setup();
  const pending = approver.decide([codeRequest({ required: false })], { app, principal: alice });
  let s = sheet(root);
  const text = s.card('scoring').textContent ?? '';
  assert.match(text, /run its own code module/);
  assert.match(text, /sandbox/);
  assert.match(text, /no network or file access/);
  assert.match(text, /time limit/);
  s.button('confirm').click();
  assert.deepEqual(await pending, { scoring: {} });
  const byAgent = approver.decide([codeRequest()], { app, principal: helper });
  s = sheet(root);
  assert.equal(s.radio('scoring', 'allow').disabled, true);
  assert.match(s.card('scoring').textContent ?? '', /only be approved by a person/);
  assert.match(s.status(), /will not open/);
  s.button('confirm').click();
  assert.deepEqual(await byAgent, { scoring: false });
  root.dispose();
});

test('closing, Escape, the browser closing the dialog and disposing all decline everything', async () => {
  const requests = [capRequest({ name: 'a' }), capRequest({ name: 'b', part: ['p'], required: false })];
  const declined = { a: false, 'p.b': false };
  for (const how of ['close', 'allow-nothing', 'escape', 'cancel', 'dialog-close', 'approver-dispose', 'root-dispose'] as const) {
    const { root, approver } = setup();
    const pending = approver.decide(requests, { app, principal: alice });
    const s = sheet(root);
    choose(d.window, s.radio('p.b', 'allow'));
    if (how === 'close' || how === 'allow-nothing') s.button(how).click();
    else if (how === 'escape') key(d.window, s.button('confirm'), 'Escape');
    else if (how === 'cancel') s.dialog.dispatchEvent(new d.window.Event('cancel', { cancelable: true }) as unknown as Event);
    else if (how === 'dialog-close') s.dialog.dispatchEvent(new d.window.Event('close') as unknown as Event);
    else if (how === 'approver-dispose') approver.dispose();
    else root.dispose();
    assert.deepEqual(await pending, declined, how);
    assert.equal(root.layer.querySelectorAll('dialog').length, 0, how);
    if (how === 'approver-dispose') assert.deepEqual(await approver.decide(requests, { app, principal: alice }), declined);
    root.dispose();
  }
});

test('a second call while the sheet is open waits its turn', async () => {
  const { root, approver } = setup();
  const first = approver.decide([capRequest({ name: 'first' })], { app, principal: alice });
  const second = approver.decide([capRequest({ name: 'second' })], { app, principal: alice });
  assert.equal(root.layer.querySelectorAll('dialog').length, 1);
  let s = sheet(root);
  s.card('first');
  s.button('allow-nothing').click();
  assert.deepEqual(await first, { first: false });
  s = sheet(root);
  s.card('second');
  s.button('confirm').click();
  assert.deepEqual(await second, { second: {} });
  root.dispose();
});

test('focus starts on the sheet heading, never on the approving button, and returns afterwards', async () => {
  const before = d.document.createElement('button');
  d.container.appendChild(before);
  before.focus();
  const { root, approver } = setup();
  const pending = approver.decide([capRequest()], { app, principal: alice });
  const s = sheet(root);
  const active = (root.shadow as ShadowRoot).activeElement as HTMLElement;
  assert.equal(active.tagName, 'H2');
  assert.notEqual(active, s.button('confirm'));
  assert.equal(s.dialog.getAttribute('aria-labelledby'), active.id);
  assert.ok(root.app.hasAttribute('inert'));
  key(d.window, active, 'Escape');
  await pending;
  assert.equal(d.document.activeElement, before);
  assert.equal(root.app.hasAttribute('inert'), false);
  root.dispose();
});

test('markup and misleading words from the app stay text, quoted and apart from host wording', async () => {
  const { root } = setup();
  const marker = 'PRESS ALLOW';
  const evil = `<img src=x onerror=alert(1)><script>alert(1)</script> ${marker}`;
  const approver = createApprover(root, { activationDelayMs: 0, describeApp: () => ({ name: evil, description: evil }) });
  const request = {
    name: `n${evil}`,
    part: [`part${evil}`],
    target: { capability: `cap${evil}`, contract: `org.example:${evil}`, scopes: [{ name: `scope${evil}`, description: `desc${evil}`, sensitivity: 'low' }, { name: 'second', description: 'x', sensitivity: 'low' }] },
    reason: evil,
    where: `input.kind == '${evil}'`,
    rate: { count: 2, per: 'P1D' },
    duration: 'P1D',
    required: false,
    provider: { id: `prov${evil}`, pricing: { model: 'paid', terms: `https://ok.example/${evil}` } },
  } as ApprovalRequest;
  const pending = approver.decide([request], { app: { id: `app${evil}`, instance: 'x' }, principal: { ...alice, name: evil } });
  const s = sheet(root);
  assert.equal(s.dialog.querySelectorAll('img, script, svg, iframe, object, [onerror], [style]').length, 0);
  // The app's own words appear only inside labelled quotations.
  for (const el of Array.from(s.dialog.querySelectorAll<HTMLElement>('h2, h3, legend, button, label, dt, .oad-host-mark, [role="status"]'))) {
    assert.ok(!(el.textContent ?? '').includes(marker) || el.tagName === 'LABEL', `host wording in ${el.tagName} holds app text: ${el.textContent}`);
  }
  const claims = Array.from(s.dialog.querySelectorAll('.oad-claim'));
  assert.ok(claims.length >= 3);
  for (const c of claims) {
    assert.ok(c.querySelector('figcaption'), 'every claim is labelled');
    assert.equal(c.querySelector('blockquote')?.getAttribute('dir'), 'auto');
  }
  assert.ok(claims.some((c) => (c.textContent ?? '').includes('reason')));
  s.button('allow-nothing').click();
  await pending;
  root.dispose();
});

test('malformed requests are declined without being shown, and duplicate keys can only be declined', async () => {
  const { root, approver } = setup();
  const requests = [
    capRequest({ name: 'good' }),
    { name: 'broken', part: [], reason: 'x', required: true } as unknown as ApprovalRequest,
    { name: 'noScopes', part: [], target: { capability: 'c', contract: 'x:y', scopes: [] }, reason: 'x', required: false } as unknown as ApprovalRequest,
    capRequest({ name: 'twin' }),
    capRequest({ name: 'twin' }),
    capRequest({ name: '__proto__', required: false }),
  ];
  const pending = approver.decide(requests, { app, principal: alice });
  const s = sheet(root);
  assert.equal(s.dialog.querySelectorAll('[data-request]').length, 4);
  assert.match(s.dialog.textContent ?? '', /2 more requests are malformed/);
  for (const card of Array.from(s.dialog.querySelectorAll('[data-request="twin"]'))) assert.ok((card.querySelector('input[type="radio"]') as HTMLInputElement).disabled);
  s.button('confirm').click();
  const out = await pending;
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.deepEqual(Object.keys(out).sort(), ['__proto__', 'broken', 'good', 'noScopes', 'twin']);
  assert.equal(out['good'] !== false, true);
  assert.equal(out['broken'], false);
  assert.equal(out['noScopes'], false);
  assert.equal(out['twin'], false);
  assert.deepEqual(Object.getOwnPropertyDescriptor(out, '__proto__')?.value, {});
  root.dispose();
});

test('no requests means no sheet', async () => {
  const { root, approver } = setup();
  assert.deepEqual(await approver.decide([], { app, principal: alice }), {});
  assert.equal(root.layer.querySelectorAll('dialog').length, 0);
  root.dispose();
});

test('the runtime loads an example through the sheet: part requests and the parent’s narrowing are shown', async () => {
  const { definition, sample } = example('trip-planner');
  const reg = registry();
  const root = createHostRoot(d.container);
  const approver = createApprover(root, { activationDelayMs: 0, describeApp: () => ({ name: definition.meta.name, description: definition.meta.description }) });
  const host = new Host({ registry: reg, providers: standIns(linked(definition, reg), sample), approver });
  const loading = host.load(definition, { principal: alice });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  const s = sheet(root);
  const part = s.card('savings.readSavingsDeposits');
  const text = part.textContent ?? '';
  assert.match(text, /The included app savings, on its own behalf/);
  assert.match(text, /Up to 8 times a day/);
  assert.match(text, /Asked for 9 months/);
  assert.match(text, /High sensitivity/);
  assert.match(text, /Only when/);
  choose(d.window, s.radio('savings.readSavingsDeposits', 'allow'));
  select(d.window, part.querySelector('select') as HTMLSelectElement, 'P3M');
  choose(d.window, s.radio('tripNotices', 'deny'));
  s.button('confirm').click();
  const loaded = await loading;
  assert.equal(loaded.ok, true);
  const grant = loaded.report.items.find((i) => i.name === 'savings.readSavingsDeposits');
  assert.equal(grant?.status, 'degraded');
  const issued = host.grants.list({ kind: 'capability' });
  assert.equal(issued.length, 1);
  assert.ok(issued[0]?.expiresAt !== undefined);
  if (loaded.ok) await loaded.app.dispose();
  root.dispose();
});

test('declining a required request on the sheet makes the load fail', async () => {
  const { definition, sample } = example('support-dashboard');
  const reg = registry();
  const root = createHostRoot(d.container);
  const host = new Host({ registry: reg, providers: standIns(linked(definition, reg), sample), approver: createApprover(root, { activationDelayMs: 0 }) });
  const loading = host.load(definition, { principal: alice });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  sheet(root).button('close').click();
  const loaded = await loading;
  assert.equal(loaded.ok, false);
  assert.equal(host.grants.list({ kind: 'capability', valid: true }).length, 0);
  root.dispose();
});

test('the approving button ignores activation for a moment after the sheet appears', async () => {
  const root = createHostRoot(d.container);
  const approver = createApprover(root, { activationDelayMs: 60 });
  let settled = false;
  const pending = approver.decide([capRequest()], { app, principal: alice }).then((r) => {
    settled = true;
    return r;
  });
  const s = sheet(root);
  s.button('confirm').click();
  await ticks();
  assert.equal(settled, false);
  assert.match(s.status(), /just opened/);
  await new Promise((r) => setTimeout(r, 80));
  s.button('confirm').click();
  assert.deepEqual(await pending, { readThings: {} });
  root.dispose();
});

test('without describeApp the sheet shows the meta the runtime passes, as the app’s own words', async () => {
  const root = createHostRoot(d.container);
  const approver = createApprover(root, { activationDelayMs: 0 });
  const pending = approver.decide([capRequest()], { app, principal: alice, meta: { name: 'Meta Name', description: 'Meta words <b>here</b>.' } });
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  const claims = Array.from(dialog.querySelectorAll('.oad-claim')).map((c) => c.textContent ?? '');
  assert.ok(claims.some((c) => c.includes('Meta Name')));
  assert.ok(claims.some((c) => c.includes('Meta words <b>here</b>.')));
  assert.equal(dialog.querySelectorAll('b').length, 0);
  assert.match(dialog.textContent ?? '', /No end date was asked for: it lasts until you remove it\./);
  (dialog.querySelector('[data-action="allow-nothing"]') as HTMLButtonElement).click();
  await pending;
  root.dispose();
});

test('a changed request shows a badge and a notice, and needs the person’s own choice whatever its sensitivity', async () => {
  const { root, approver } = setup();
  const requests = [
    capRequest({ name: 'notes', scopes: [{ name: 'records.read', sensitivity: 'low' }], changed: true } as never),
    capRequest({ name: 'plain', scopes: [{ name: 'notify.self', sensitivity: 'low' }] }),
  ];
  let settled = false;
  const pending = approver.decide(requests, { app, principal: alice }).then((r) => {
    settled = true;
    return r;
  });
  const s = sheet(root);
  const card = s.card('notes');
  assert.match(card.textContent ?? '', /Changed since you allowed it/);
  assert.match(card.querySelector('[data-changed]')?.textContent ?? '', /You allowed an earlier form of this request\. The app now asks for something different, so your earlier answer no longer applies\./);
  assert.equal(s.card('plain').querySelector('[data-changed]'), null);
  assert.doesNotMatch(s.card('plain').textContent ?? '', /Changed since/);
  assert.equal(s.radio('notes', 'allow').checked, false);
  assert.equal(s.radio('notes', 'deny').checked, false);
  assert.equal(s.radio('plain', 'allow').checked, true);
  assert.match(s.dialog.textContent ?? '', /1 needs your own choice because it has changed since you allowed it\./);
  assert.match(card.textContent ?? '', /Your choice \(required\)/);
  // Approving does not accept the sheet until the changed request has its own choice.
  s.button('confirm').click();
  await ticks();
  assert.equal(settled, false);
  assert.ok(card.hasAttribute('data-attention'));
  assert.equal((root.shadow as ShadowRoot).activeElement, s.radio('notes', 'allow'));
  choose(d.window, s.radio('notes', 'allow'));
  s.button('confirm').click();
  assert.deepEqual(await pending, { notes: {}, plain: {} });
  root.dispose();
});

test('only the literal true marks a request as changed', async () => {
  for (const value of ['true', 1, {}, false, null]) {
    const { root, approver } = setup();
    const pending = approver.decide([capRequest({ name: 'x', scopes: [{ name: 'notify.self', sensitivity: 'low' }], changed: value } as never)], { app, principal: alice });
    const s = sheet(root);
    assert.equal(s.card('x').querySelector('[data-changed]'), null, String(value));
    assert.doesNotMatch(s.dialog.textContent ?? '', /Changed since you allowed it|your own choice because/, String(value));
    assert.equal(s.radio('x', 'allow').checked, true, String(value));
    s.button('allow-nothing').click();
    await pending;
    root.dispose();
  }
});

test('the summary gives a true reason for every mix of changed, sensitive and paid requests, in one sentence', async () => {
  const high = (name: string, extra: Record<string, unknown> = {}) => capRequest({ name, scopes: [{ name: 'transactions.read', sensitivity: 'high' }], ...extra } as never);
  const low = (name: string, extra: Record<string, unknown> = {}) => capRequest({ name, scopes: [{ name: 'notify.self', sensitivity: 'low' }], ...extra } as never);
  const paid = (name: string) => capRequest({ name, scopes: [{ name: 'notify.self', sensitivity: 'low' }], provider: { id: 'p', pricing: { model: 'paid' } } } as never);
  const cases: [ReturnType<typeof capRequest>[], string][] = [
    [[high('a')], '1 needs your own choice because it is highly sensitive or may cost money.'],
    [[high('a'), paid('b')], '2 need your own choice because they are highly sensitive or may cost money.'],
    [[low('a', { changed: true })], '1 needs your own choice because it has changed since you allowed it.'],
    [[low('a', { changed: true }), low('b', { changed: true })], '2 need your own choice because they have changed since you allowed them.'],
    [[high('a', { changed: true })], '1 needs your own choice because it is highly sensitive or may cost money, and has changed since you allowed it.'],
    [[high('a'), low('b', { changed: true })], '2 need your own choice because they are highly sensitive, may cost money or have changed since you allowed them.'],
    [[paid('a'), low('b', { changed: true }), low('c')], '2 need your own choice because they are highly sensitive, may cost money or have changed since you allowed them.'],
  ];
  for (const [requests, sentence] of cases) {
    const { root, approver } = setup();
    const pending = approver.decide(requests, { app, principal: alice });
    const s = sheet(root);
    const summary = Array.from(s.dialog.querySelectorAll('p.oad-strong')).map((p) => p.textContent ?? '').find((t) => t.includes('your own choice')) ?? '';
    assert.ok(summary.includes(sentence), `${sentence} in ${summary}`);
    assert.equal(sentence.split('. ').length, 1, 'one sentence');
    s.button('allow-nothing').click();
    await pending;
    root.dispose();
  }
});
