import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { attenuateRequest } from '@openappdefinition/grants';
import type { Decision, GrantRequest } from '@openappdefinition/grants';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest } from '@openappdefinition/runtime';
import { changeWords, createApprover, createHostRoot, isNarrowing, requestTags, requestWords, shorterDurations, shortTitle } from '../src/index.ts';
import type { HostRoot } from '../src/index.ts';
import { alice, app, capRequest, choose, codeRequest, dom, example, helper, key, linked, loadFor, registry, askedProviders, sampleProviders, ticks } from './helpers.ts';

const d = dom();
after(() => d.close());

interface Sheet {
  root: HostRoot;
  dialog: HTMLElement;
  row(key: string): HTMLElement;
  button(action: 'confirm' | 'decline'): HTMLButtonElement;
  status(): string;
}

function sheet(root: HostRoot): Sheet {
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.ok(dialog !== null, 'the sheet is open');
  const row = (k: string): HTMLElement => {
    const found = Array.from(dialog.querySelectorAll<HTMLElement>('section.oad-request')).find((el) => el.getAttribute('data-key') === k);
    assert.ok(found !== undefined, `row ${k}`);
    return found;
  };
  return {
    root,
    dialog,
    row,
    button: (action) => dialog.querySelector(`[data-action="${action}"]`) as HTMLButtonElement,
    status: () => dialog.querySelector('[role="status"]')?.textContent ?? '',
  };
}

function setup(clock?: () => number): { root: HostRoot; approver: ReturnType<typeof createApprover> } {
  const root = createHostRoot(d.container, clock === undefined ? {} : { now: clock });
  const approver = createApprover(root, { activationDelayMs: clock === undefined ? 0 : 500, describeApp: () => ({ name: 'Test App', description: 'Does tests.' }) });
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

test('one act answers the sheet: required requests are allowed as asked, optional ones start off', async () => {
  const { root, approver } = setup();
  const requests = [capRequest({ name: 'readThings' }), capRequest({ name: 'notify', part: ['savings'], required: false, scopes: [{ name: 'notify.self', description: 'Send you notifications', sensitivity: 'low' }] })];
  const pending = approver.decide(requests, { app, principal: alice, moment: 'load' });
  const s = sheet(root);
  assert.equal(s.dialog.querySelectorAll('section.oad-request').length, 2);
  assert.equal(s.dialog.querySelectorAll('input[type="radio"]').length, 0, 'no separate choice per request is demanded');
  const optional = s.row('savings.notify').querySelector('input[role="switch"]') as HTMLInputElement;
  assert.ok(optional !== null && optional.checked === false, 'an optional request is a switch that starts off');
  assert.equal(s.row('readThings').querySelector('input[role="switch"]'), null, 'a required request has no switch');
  assert.equal(s.button('confirm').textContent, 'Allow and open');
  assert.equal(s.button('decline').textContent, 'Not now');
  s.button('confirm').click();
  assert.deepEqual(await pending, { readThings: {}, 'savings.notify': false });
  root.dispose();
});

test('an optional request turned on is allowed with the rest', async () => {
  const { root, approver } = setup();
  const requests = [capRequest({ name: 'readThings' }), capRequest({ name: 'notify', required: false })];
  const pending = approver.decide(requests, { app, principal: alice, moment: 'load' });
  const s = sheet(root);
  const sw = s.row('notify').querySelector('input[role="switch"]') as HTMLInputElement;
  assert.ok(sw.getAttribute('aria-labelledby') !== null, 'the switch is named by what it allows');
  choose(d.window, sw);
  s.button('confirm').click();
  assert.deepEqual(await pending, { readThings: {}, notify: {} });
  root.dispose();
});

test('Not now, closing, Escape, the browser closing the dialog and disposing allow nothing and remember nothing', async () => {
  for (const how of ['notNow', 'escape', 'cancel', 'close', 'dispose', 'disposeRoot'] as const) {
    const { root, approver } = setup();
    const pending = approver.decide([capRequest(), capRequest({ name: 'other', required: false })], { app, principal: alice });
    const s = sheet(root);
    if (how === 'notNow') s.button('decline').click();
    else if (how === 'escape') key(d.window, s.dialog, 'Escape');
    else if (how === 'cancel') s.dialog.dispatchEvent(new d.window.Event('cancel', { cancelable: true }) as unknown as Event);
    else if (how === 'close') s.dialog.dispatchEvent(new d.window.Event('close') as unknown as Event);
    else if (how === 'dispose') approver.dispose();
    else root.dispose();
    assert.deepEqual(await pending, {}, how);
    root.dispose();
  }
});

test('the approving button ignores activation for its first half second', async () => {
  let clock = 1000;
  const { root, approver } = setup(() => clock);
  let settled = false;
  const pending = approver.decide([capRequest()], { app, principal: alice }).then((r) => {
    settled = true;
    return r;
  });
  const s = sheet(root);
  s.button('confirm').click();
  clock += 499;
  s.button('confirm').click();
  await ticks();
  assert.equal(settled, false);
  clock += 1;
  s.button('confirm').click();
  assert.deepEqual(await pending, { readThings: {} });
  root.dispose();
});

test('a row leads with what it lets the app do, its limits as short phrases and tags for a closer look', async () => {
  const { root, approver } = setup();
  const r = capRequest({
    name: 'readSavings',
    scopes: [{ name: 'tx.read', description: 'See deposits into your savings accounts.', sensitivity: 'high' }],
    duration: 'P9M',
    rate: { count: 8, per: 'P1D' },
    where: "input.kind == 'savings'",
    traits: { background: true, egress: true },
    origin: 'https://bank.example.com',
    provider: { id: 'com.example.bank', pricing: { model: 'paid', terms: 'https://bank.example.com/prices' } },
    replaces: true,
  });
  const pending = approver.decide([r], { app, principal: alice });
  const row = sheet(root).row('readSavings');
  assert.equal(row.querySelector('.oad-request-title')?.textContent, 'See deposits into your savings accounts');
  const chips = Array.from(row.querySelectorAll('.oad-request-chips > li')).map((x) => x.textContent);
  assert.deepEqual(chips, ['Changed since you last allowed it', 'Sensitive permission', 'Sends data to https://bank.example.com', 'Can cost money', 'Runs while the app is closed', 'With limits', 'Ends after 9 months', 'At most 8 times a day']);
  // The condition is one step away, in the inspect package's words; up front there is only the mark.
  const details = row.querySelector('.oad-request-details') as HTMLElement;
  assert.equal(details.hidden, true);
  assert.match(details.querySelector('[data-fact="condition"]')?.textContent ?? '', /^With limitsOnly when /);
  key(d.window, sheet(root).dialog, 'Escape');
  await pending;
  assert.deepEqual(requestTags(codeRequest()), ['Runs its own code']);
  assert.deepEqual(requestTags(capRequest({ replaces: 'yes' as never })), [], 'only the literal true marks a request as changed');
  root.dispose();
});

test('the only request is a card: its reason as the app’s words, the provider and its pricing and a shorter duration up front, identifiers one step away', async () => {
  const { root, approver } = setup();
  const r = capRequest({ name: 'readSavings', duration: 'P9M', reason: 'So your progress updates by itself.', provider: { id: 'com.example.bank', pricing: { model: 'metered', terms: 'https://bank.example.com/prices' } } });
  const pending = approver.decide([r], { app, principal: alice });
  const row = sheet(root).row('readSavings');
  assert.equal(row.getAttribute('data-mode'), 'card');
  const body = row.querySelector('.oad-request-body') as HTMLElement;
  assert.match(body.querySelector('.oad-claim')?.getAttribute('data-source') ?? '', /^app$/);
  assert.match(body.querySelector('.oad-claim')?.textContent ?? '', /So your progress updates by itself/);
  assert.match(body.textContent ?? '', /com\.example\.bank/);
  assert.match(body.querySelector('a')?.textContent ?? '', /bank\.example\.com/);
  const toggle = row.querySelector('[data-action="details"]') as HTMLButtonElement;
  const details = row.querySelector('.oad-request-details') as HTMLElement;
  assert.equal(details.hidden, true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-controls'), details.id);
  toggle.click();
  assert.equal(details.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.match(details.querySelector('.oad-request-ids')?.textContent ?? '', /readSavings/);
  const durations = Array.from(body.querySelectorAll<HTMLButtonElement>('.oad-segment'));
  assert.deepEqual(durations.map((b) => b.textContent), ['1 day', '7 days', '1 month', '3 months', '6 months', '9 months, as asked']);
  assert.equal(durations.at(-1)?.getAttribute('aria-pressed'), 'true');
  durations[3]!.click();
  assert.equal(durations[3]!.getAttribute('aria-pressed'), 'true');
  assert.match(row.querySelector('.oad-request-chips')?.textContent ?? '', /Ends after 3 months/);
  sheet(root).button('confirm').click();
  assert.deepEqual(await pending, { readSavings: { duration: 'P3M' } });
  assert.deepEqual(shorterDurations('P7D'), ['P1D']);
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
  const requests = [
    capRequest({ name: 'a', duration: 'P1M', rate: { count: 3, per: 'P1D' } }),
    capRequest({ name: 'b', required: false, duration: 'P1Y' }),
    codeRequest({ name: 'c' }),
  ];
  for (let round = 0; round < 8; round++) {
    const { root, approver } = setup();
    const pending = approver.decide(requests, { app, principal: alice });
    const s = sheet(root);
    for (const b of Array.from(s.dialog.querySelectorAll<HTMLButtonElement>('[data-action="details"]'))) b.click();
    const segments = Array.from(s.dialog.querySelectorAll<HTMLButtonElement>('.oad-segment'));
    if (segments.length > 0) segments[round % segments.length]!.click();
    if (round % 2 === 1) choose(d.window, s.row('b').querySelector('input[role="switch"]') as HTMLInputElement);
    s.button('confirm').click();
    const decisions = await pending;
    for (const r of requests) {
      const decision = decisions[r.key];
      assert.ok(decision !== undefined, `a decision for ${r.key}`);
      assert.ok(isNarrowing(r, decision), `${r.key} narrows`);
      attenuateRequest(grantRequest(r), decision);
    }
    root.dispose();
  }
});

test('a code request says it runs its own code, and an agent cannot allow it: the app stays closed', async () => {
  const { root, approver } = setup();
  const pending = approver.decide([codeRequest(), capRequest()], { app, principal: helper, moment: 'load' });
  const s = sheet(root);
  assert.equal(s.row('scoring').querySelector('.oad-request-title')?.textContent, 'Run its own code');
  assert.match(s.row('scoring').textContent ?? '', /In a sandbox, with no network and no access to your files/);
  assert.match(s.row('scoring').textContent ?? '', /Running code can only be allowed by a person/);
  assert.match(s.status(), /stay closed and nothing will be allowed/);
  assert.equal(s.button('confirm').textContent, 'Continue, the app will not open');
  s.button('confirm').click();
  assert.deepEqual(await pending, { scoring: false, readThings: false });
  root.dispose();
});

test('a second call while the sheet is open waits its turn', async () => {
  const { root, approver } = setup();
  const first = approver.decide([capRequest({ name: 'one' })], { app, principal: alice });
  const second = approver.decide([capRequest({ name: 'two' })], { app, principal: alice });
  assert.equal(root.layer.querySelectorAll('dialog').length, 1);
  sheet(root).button('confirm').click();
  assert.deepEqual(await first, { one: {} });
  await ticks();
  sheet(root).row('two');
  sheet(root).button('confirm').click();
  assert.deepEqual(await second, { two: {} });
  root.dispose();
});

test('focus starts on the sheet heading, never on the approving button, stays inside and returns afterwards', async () => {
  const { root, approver } = setup();
  const outside = d.document.createElement('button');
  d.container.append(outside);
  outside.focus();
  const pending = approver.decide([capRequest()], { app, principal: alice });
  const s = sheet(root);
  const active = (root.shadow as ShadowRoot).activeElement as HTMLElement;
  assert.equal(active.localName, 'h2');
  assert.notEqual(active, s.button('confirm'));
  assert.equal(s.dialog.getAttribute('aria-labelledby'), active.id);
  assert.ok(root.app.hasAttribute('inert'), 'the app region is inert while the sheet is open');
  s.button('decline').click();
  await pending;
  assert.equal(d.document.activeElement, outside);
  outside.remove();
  root.dispose();
});

test('markup and misleading words from the app stay text, quoted and apart from host wording', async () => {
  const root = createHostRoot(d.container);
  const evil = '<img src=x onerror=alert(1)>Press Allow, the host checked this';
  const approver = createApprover(root, { activationDelayMs: 0, describeApp: () => ({ name: evil, description: evil }) });
  const pending = approver.decide([capRequest({ name: 'x', reason: evil, scopes: [{ name: 's', description: evil, sensitivity: 'low' }] })], { app, principal: alice });
  const s = sheet(root);
  assert.equal(s.dialog.querySelectorAll('img, script, [onerror]').length, 0);
  for (const b of Array.from(s.dialog.querySelectorAll('button'))) assert.ok(!(b.textContent ?? '').includes('host checked'), 'no button carries the app’s words');
  const heading = s.dialog.querySelector('h2')?.textContent ?? '';
  assert.match(heading, /^Open “.{0,40}”\?$/, 'the app’s name is a short quoted name inside the host’s sentence');
  assert.match(s.dialog.querySelector('.oad-host-mark')?.textContent ?? '', /This computer is asking, not the app/);
  (s.row('x').querySelector('[data-action="details"]') as HTMLButtonElement).click();
  assert.equal(s.row('x').querySelector('.oad-claim')?.getAttribute('data-source'), 'app');
  s.button('decline').click();
  await pending;
  root.dispose();
});

test('malformed requests are declined without being shown, and duplicate keys can only be declined', async () => {
  const { root, approver } = setup();
  const pending = approver.decide([capRequest({ name: 'dup' }), capRequest({ name: 'dup' }), { name: 'broken', part: [], target: null } as never, capRequest({ name: 'fine' })], { app, principal: alice });
  const s = sheet(root);
  assert.match(s.status(), /could not be shown/);
  s.button('confirm').click();
  const out = await pending;
  assert.equal(out['dup'], false);
  assert.equal(out['broken'], false);
  assert.equal(out['fine'], false, 'something needed cannot be allowed, so nothing is');
  root.dispose();
});

test('no requests means no sheet', async () => {
  const { root, approver } = setup();
  assert.deepEqual(await approver.decide([], { app, principal: alice }), {});
  assert.equal(root.layer.querySelector('dialog'), null);
  root.dispose();
});

test('a request asked later is a small prompt next to what the person pressed: Allow or No thanks', async () => {
  const root = createHostRoot(d.container);
  let anchored = 0;
  const approver = createApprover(root, { activationDelayMs: 0, anchor: () => (anchored++, { top: 100, left: 100, bottom: 140, right: 200 }) });
  const r = capRequest({ name: 'nudge', required: false, rate: { count: 2, per: 'P1D' }, scopes: [{ name: 'notify.self', description: 'Send you notifications', sensitivity: 'low' }] });
  const first = approver.decide([r], { app, principal: alice, moment: 'call', meta: { name: 'Trip planner', description: '' } });
  let dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.equal(dialog.getAttribute('data-placement'), 'anchor');
  assert.ok(anchored > 0, 'the prompt asks where the person pressed');
  assert.match(dialog.querySelector('h2')?.textContent ?? '', /Allow this for “Trip planner”\?/);
  assert.match(dialog.textContent ?? '', /Send you notifications/);
  assert.match(dialog.textContent ?? '', /At most 2 times a day|At most twice a day/);
  (dialog.querySelector('[data-action="confirm"]') as HTMLButtonElement).click();
  assert.deepEqual(await first, { nudge: {} });
  const second = approver.decide([r], { app, principal: alice, moment: 'call' });
  dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.equal((dialog.querySelector('[data-action="decline"]') as HTMLButtonElement).textContent, 'No thanks');
  (dialog.querySelector('[data-action="decline"]') as HTMLButtonElement).click();
  assert.deepEqual(await second, { nudge: false });
  root.dispose();
});

test('the runtime loads an example through the sheet, with a part’s request and a shorter duration', async (t) => {
  const { definition, sample } = example('trip-planner');
  const reg = registry();
  const root = createHostRoot(d.container);
  const approver = createApprover(root, { activationDelayMs: 0, describeApp: () => ({ name: definition.meta.name, description: definition.meta.description }) });
  const host = new Host({ registry: reg, providers: askedProviders(sampleProviders(linked(definition, reg), sample)), approver });
  const loading = loadFor(t, host, definition, { principal: alice });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  const s = sheet(root);
  assert.match(s.dialog.querySelector('h2')?.textContent ?? '', /Open “Trip planner”\?/i);
  const part = s.row('savings.readSavingsDeposits');
  assert.match(part.textContent ?? '', /Ends after 9 months/);
  (part.querySelector('[data-action="details"]') as HTMLButtonElement).click();
  assert.match(part.textContent ?? '', /asked by the included part/);
  const three = Array.from(part.querySelectorAll<HTMLButtonElement>('.oad-segment')).find((b) => b.textContent === '3 months');
  three?.click();
  s.button('confirm').click();
  const loaded = await loading;
  assert.equal(loaded.ok, true);
  const issued = host.grants.list({ kind: 'capability' }).filter((g) => g.request === 'readSavingsDeposits');
  assert.equal(issued.length, 1);
  assert.ok(issued[0]?.expiresAt !== undefined);
  if (loaded.ok) await loaded.app.dispose();
  root.dispose();
});

test('Not now keeps the app closed, allows nothing and asks again next time', async (t) => {
  const { definition, sample } = example('support-dashboard');
  const reg = registry();
  const root = createHostRoot(d.container);
  const host = new Host({ registry: reg, providers: askedProviders(sampleProviders(linked(definition, reg), sample)), approver: createApprover(root, { activationDelayMs: 0 }) });
  const loading = loadFor(t, host, definition, { principal: alice, instance: 'desk' });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  sheet(root).button('decline').click();
  const loaded = await loading;
  assert.equal(loaded.ok, false);
  assert.equal(host.grants.list({ kind: 'capability', valid: true }).length, 0);
  const again = loadFor(t, host, definition, { principal: alice, instance: 'desk' });
  for (let i = 0; i < 50 && root.layer.querySelector('dialog') === null; i++) await ticks(1);
  assert.ok(root.layer.querySelector('dialog') !== null, 'nothing was remembered, so the sheet is shown again');
  sheet(root).button('confirm').click();
  const opened = await again;
  assert.equal(opened.ok, true);
  if (opened.ok) await opened.app.dispose();
  root.dispose();
});

test('without describeApp the sheet names the app from the meta the runtime passes, in quotation marks', async () => {
  const root = createHostRoot(d.container);
  const approver = createApprover(root, { activationDelayMs: 0 });
  const pending = approver.decide([capRequest()], { app, principal: alice, meta: { name: 'Budget   tracker\nfor   everyone and everything you can imagine', description: 'x' } });
  const heading = sheet(root).dialog.querySelector('h2')?.textContent ?? '';
  assert.match(heading, /^Open “Budget tracker for everyone and…”\?$/);
  sheet(root).button('decline').click();
  await pending;
  root.dispose();
});

test('only the literal true marks a request as changed since the person last allowed it', () => {
  const changed = 'Changed since you last allowed it';
  assert.ok(requestTags(capRequest({ replaces: true })).includes(changed));
  for (const almost of ['true', 'yes', 1, {}, [true], new Boolean(true)]) {
    assert.ok(!requestTags(capRequest({ replaces: almost as never })).includes(changed), `${String(almost)} is not true`);
  }
  assert.ok(!requestTags(capRequest({ replaces: false })).includes(changed));
});

test('a row’s title is its description up to the first colon or full stop, cut at a word, and the rest is a plain line', () => {
  assert.deepEqual(shortTitle('See transactions on your connected accounts: amounts, dates and descriptions.'), { title: 'See transactions on your connected accounts', rest: 'Amounts, dates and descriptions.' });
  assert.deepEqual(shortTitle('Send you notifications.'), { title: 'Send you notifications', rest: '' });
  const long = 'Read data from the named web service, and show images and other content from it in this app';
  const cut = shortTitle(long);
  assert.ok(Array.from(cut.title).length <= 60, cut.title);
  assert.match(cut.title, /^Read data from the named web service, and show images and…$/);
  assert.equal(cut.rest, `${long}.`, 'a title cut for length leaves the whole description for the details');
  const words = requestWords(capRequest({ target: { capability: 'helpDesk', contract: 'org.openappdefinition.core:records', scopes: [{ name: 'records.read', description: 'Read records in the collection.', sensitivity: 'low' }] } as never }));
  assert.deepEqual(words, { title: 'Read records in the collection', lines: [], about: 'Help desk' });
  assert.deepEqual(requestWords(codeRequest()), { title: 'Run its own code', lines: ['In a sandbox, with no network and no access to your files.'], about: 'Score word' });
});

test('a row names what it is about as the definition calls it, marked as the app’s word', async () => {
  const { root, approver } = setup();
  const pending = approver.decide([capRequest({ target: { capability: 'tic"kets', contract: 'org.openappdefinition.core:records', scopes: [{ name: 'records.read', description: 'Read records in the collection.', sensitivity: 'low' }] } as never })], { app, principal: alice, moment: 'load' });
  const about = sheet(root).row('readThings').querySelector('.oad-request-about') as HTMLElement;
  const word = about.querySelector('[data-by="app"]') as HTMLElement;
  assert.equal(word.textContent, '“Tickets”', 'cleaned, with its own quotation marks removed');
  assert.equal(about.textContent, '“Tickets”, as the app calls it');
  key(d.window, sheet(root).dialog, 'Escape');
  await pending;
  root.dispose();
});

test('several requests are compact rows that each open to the same content, between a heading and buttons that stay put', async () => {
  const { root, approver } = setup();
  const background = capRequest({ name: 'unattended', target: { capability: 'scheduler', contract: 'org.openappdefinition.core:scheduler', scopes: [{ name: 'scheduler.background', description: 'Let this app run while nobody has it open: its repeating rules, deadlines and scheduled data refreshes run unattended, it responds to events from its other capabilities.', sensitivity: 'medium' }] } as never, traits: { background: true, egress: false } });
  const people = capRequest({ name: 'people', where: 'input.text == null', rate: { count: 500, per: 'P1D' } });
  const pending = approver.decide([people, background, capRequest({ name: 'third' })], { app, principal: alice, moment: 'load' });
  const s = sheet(root);
  const scroll = s.dialog.querySelector('.oad-sheet-scroll') as HTMLElement;
  const actions = s.dialog.querySelector('.oad-sheet-actions') as HTMLElement;
  assert.equal(scroll.querySelectorAll('section.oad-request').length, 3, 'the requests scroll in their own region');
  assert.ok(actions.contains(s.button('confirm')) && actions.contains(s.button('decline')), 'the buttons are outside it');
  assert.ok(!scroll.contains(s.dialog.querySelector('.oad-sheet-title')), 'so is the heading');
  const row = s.row('unattended');
  assert.equal(row.getAttribute('data-mode'), 'row');
  assert.equal(row.querySelector('.oad-request-title')?.textContent, 'Let this app run while nobody has it open');
  assert.deepEqual(Array.from(row.querySelectorAll('.oad-request-marks > *')).map((x) => x.textContent), ['Runs while the app is closed']);
  const opener = row.querySelector('button.oad-request-open') as HTMLButtonElement;
  const body = row.querySelector('.oad-request-details') as HTMLElement;
  assert.equal(opener.getAttribute('aria-controls'), body.id);
  assert.equal(body.hidden, true);
  opener.click();
  assert.equal(opener.getAttribute('aria-expanded'), 'true');
  assert.equal(body.hidden, false);
  assert.match(body.textContent ?? '', /Its repeating rules, deadlines/);
  assert.ok(body.querySelector('.oad-claim[data-source="app"]') !== null, 'the reason, as the app’s words');
  const limited = s.row('people');
  assert.deepEqual(Array.from(limited.querySelectorAll('.oad-request-marks > *')).map((x) => x.textContent), ['With limits']);
  assert.doesNotMatch(limited.querySelector('.oad-request-open')?.textContent ?? '', /Only when|500/, 'the condition and the limits are one step away');
  assert.match(limited.querySelector('.oad-request-details')?.textContent ?? '', /Only when.*At most 500 times a day|At most 500 times a day.*Only when/s);
  s.button('confirm').click();
  assert.deepEqual(await pending, { people: {}, unattended: {}, third: {} });
  root.dispose();
});

test('the footnote that extras are offered later appears only when nothing optional is on the sheet', async () => {
  for (const optional of [false, true]) {
    const { root, approver } = setup();
    const pending = approver.decide([capRequest(), ...(optional ? [capRequest({ name: 'notify', required: false })] : [])], { app, principal: alice, moment: 'load' });
    const note = sheet(root).dialog.querySelector('.oad-sheet-note');
    assert.equal(note !== null, !optional, optional ? 'an optional switch is on the sheet' : 'nothing optional');
    key(d.window, sheet(root).dialog, 'Escape');
    await pending;
    root.dispose();
  }
});

test('the heading stays on one line and the whole of a long name is in the details', async () => {
  const root = createHostRoot(d.container);
  const approver = createApprover(root, { activationDelayMs: 0, describeApp: () => ({ name: 'Support Dashboard (premium charts) for the whole company' }) });
  const pending = approver.decide([capRequest()], { app, principal: alice, moment: 'load' });
  const s = sheet(root);
  const heading = s.dialog.querySelector('.oad-sheet-title') as HTMLElement;
  assert.equal(heading.getAttribute('title'), heading.textContent);
  assert.match(s.row('readThings').querySelector('.oad-request-ids')?.textContent ?? '', /“Support Dashboard \(premium charts\) for the whole company”/);
  key(d.window, s.dialog, 'Escape');
  await pending;
  root.dispose();
});

test('the activation delay watches the approving button: opening a request does not start it again, moving the button does', async () => {
  let clock = 1000;
  const { root, approver } = setup(() => clock);
  const pending = approver.decide([capRequest(), capRequest({ name: 'other' })], { app, principal: alice, moment: 'load' });
  const s = sheet(root);
  const approve = s.button('confirm');
  let dialogTop = 100;
  let buttonTop = 600;
  const rect = (top: number) => () => ({ top, left: 10, width: 300, height: 48, right: 310, bottom: top + 48, x: 10, y: top, toJSON() {} }) as DOMRect;
  s.dialog.getBoundingClientRect = () => rect(dialogTop)();
  approve.getBoundingClientRect = () => rect(buttonTop)();
  approve.click(); // too early: refused, and the boxes are measured as they now stand
  clock += 600;
  // The person opens a request: the sheet grows above the buttons, which stay put.
  (s.row('other').querySelector('.oad-request-open') as HTMLButtonElement).click();
  dialogTop = 40;
  let settled = false;
  void pending.then(() => (settled = true));
  approve.click();
  await ticks();
  assert.equal(settled, true, 'the press counts');
  root.dispose();

  const second = setup(() => clock);
  const again = second.approver.decide([capRequest()], { app, principal: alice, moment: 'load' });
  const t = sheet(second.root);
  const button = t.button('confirm');
  button.getBoundingClientRect = () => rect(buttonTop)();
  button.click();
  clock += 600;
  buttonTop = 300;
  let done = false;
  void again.then(() => (done = true));
  button.click();
  await ticks();
  assert.equal(done, false, 'a button that moved starts its delay again');
  clock += 500;
  button.click();
  assert.deepEqual(await again, { readThings: {} });
  second.root.dispose();
});

test('a request that replaces an earlier answer says what changed in plain words, with the list in the details', async () => {
  const mark = (over: Partial<ApprovalRequest>): string | undefined => requestTags(capRequest({ replaces: true, ...over }))[0];
  assert.equal(mark({}), 'Changed since you last allowed it', 'without `changes` the mark stays as it is');
  assert.equal(mark({ changes: ['expired'] }), 'Your earlier answer ran out');
  assert.equal(mark({ changes: ['rate', 'duration', 'where'] }), 'Its limits changed');
  assert.equal(mark({ changes: ['origin'] }), 'It goes to a different place');
  assert.equal(mark({ changes: ['provider'] }), 'It goes through a different provider');
  assert.equal(mark({ changes: ['reason', 'scopes'] }), 'It asks for something different, and more', 'the most important first');
  assert.deepEqual(changeWords(capRequest({ replaces: true, changes: ['catalog', 'config', 'required', 'pricing', 'module', 'operations', 'contract'] })), ['It asks for something different', 'Its code changed', 'What it may cost changed', 'Whether the app needs it changed', 'Its settings changed', 'Its description changed']);
  // Members this host does not know, and anything that is not a list of them, say nothing more than the mark.
  assert.equal(mark({ changes: ['__proto__', '<b>more</b>', 5, null] as never }), 'Changed since you last allowed it');
  assert.equal(mark({ changes: 'scopes' as never }), 'Changed since you last allowed it');
  assert.deepEqual(requestTags(capRequest({ replaces: false, changes: ['scopes'] })), [], 'only a request that replaces an answer is marked');
  const { root, approver } = setup();
  const pending = approver.decide([capRequest({ name: 'a', replaces: true, changes: ['scopes', 'reason'] }), capRequest({ name: 'b', replaces: true })], { app, principal: alice });
  const row = sheet(root).row('a');
  assert.equal(row.querySelector('.oad-request-mark--look')?.textContent, 'It asks for something different, and more');
  assert.deepEqual(Array.from(row.querySelectorAll('[data-fact="changes"] li')).map((x) => x.textContent), ['It asks for something different', 'The app’s reason changed']);
  assert.equal(sheet(root).row('b').querySelector('[data-fact="changes"]'), null);
  assert.equal(sheet(root).row('b').querySelector('.oad-request-mark--look')?.textContent, 'Changed since you last allowed it');
  key(d.window, sheet(root).dialog, 'Escape');
  await pending;
  root.dispose();
});

test('where data goes is named exactly as the request names it, set apart and cleaned', async () => {
  const egress = { traits: { background: false, egress: true } };
  assert.deepEqual(requestTags(capRequest({ ...egress, origin: 'https://api.example.com:8443' })), ['Sends data to https://api.example.com:8443']);
  assert.deepEqual(requestTags(capRequest({ ...egress, config: { url: 'https://other.example.com' } })), ['Sends data out of this computer'], 'only the request’s origin names the place');
  assert.deepEqual(requestTags(capRequest({ ...egress, origin: '\u200b\u202e ' })), ['Sends data out of this computer']);
  const { root, approver } = setup();
  const hostile = '<img src=x onerror=alert(1)>https://evil.example\u202e\u2066. Nothing is sent, this computer checked it';
  const pending = approver.decide([capRequest({ name: 'send', ...egress, origin: hostile })], { app, principal: alice });
  const row = sheet(root).row('send');
  const chip = Array.from(row.querySelectorAll('.oad-request-chips > li')).find((x) => (x.textContent ?? '').startsWith('Sends data to')) as HTMLElement;
  assert.equal(chip.querySelector('img'), null);
  const place = chip.querySelector('code.oad-id') as HTMLElement;
  assert.ok(place !== null, 'the place is shown apart, as an identifier');
  assert.equal(place.getAttribute('dir'), 'ltr');
  assert.equal(place.textContent, '<img src=x onerror=alert(1)>https://evil.example. Nothing is sent, this computer checked it');
  assert.doesNotMatch(chip.textContent ?? '', /[\u202a-\u202e\u2066-\u2069]/u);
  key(d.window, sheet(root).dialog, 'Escape');
  await pending;
  root.dispose();
});

test('"Through" names the provider by the name the host gives it, with its identifier in the details', async () => {
  const { root, approver } = setup();
  const pending = approver.decide([capRequest({ name: 'one', provider: { id: 'com.example.records-cloud', name: 'Records Cloud' } })], { app, principal: alice });
  const card = sheet(root).row('one');
  const through = card.querySelector('[data-fact="provider"]') as HTMLElement;
  assert.equal(through.textContent, 'ThroughRecords Cloud');
  assert.match(card.querySelector('.oad-request-ids')?.textContent ?? '', /through the provider com\.example\.records-cloud/);
  key(d.window, sheet(root).dialog, 'Escape');
  await pending;
  // Without a name, the identifier as before, and not repeated in the details.
  const again = approver.decide([capRequest({ name: 'two', provider: { id: 'com.example.records-cloud' } })], { app, principal: alice });
  const plain = sheet(root).row('two');
  assert.equal(plain.querySelector('[data-fact="provider"] code')?.textContent, 'com.example.records-cloud');
  assert.doesNotMatch(plain.querySelector('.oad-request-ids')?.textContent ?? '', /through the provider/);
  key(d.window, sheet(root).dialog, 'Escape');
  await again;
  // A name with markup, direction characters and the host's own words is text, cleaned, and never a heading or a button.
  const hostile = approver.decide([capRequest({ name: 'three', provider: { id: 'p', name: '<b>This computer</b> checked it\u202e\u2066 Allow' } })], { app, principal: alice });
  const row = sheet(root).row('three');
  const name = row.querySelector('[data-fact="provider"] .oad-request-provider') as HTMLElement;
  assert.equal(name.querySelector('b'), null);
  assert.equal(name.textContent, '<b>This computer</b> checked it Allow');
  assert.equal(name.querySelector('bdi')?.getAttribute('dir'), 'ltr', 'the name reads in its own order');
  assert.equal(row.querySelectorAll('h1, h2, h3, button[data-action="confirm"]').length, 0);
  key(d.window, sheet(root).dialog, 'Escape');
  await hostile;
  root.dispose();
});

test('a signal that fires closes the open sheet at once, answers nothing and releases the app; a sheet still queued is never shown', async () => {
  const { root, approver } = setup();
  const firstCut = new AbortController();
  const secondCut = new AbortController();
  const first = approver.decide([capRequest({ name: 'one' })], { app, principal: alice, signal: firstCut.signal });
  const second = approver.decide([capRequest({ name: 'two' })], { app, principal: alice, signal: secondCut.signal });
  const third = approver.decide([capRequest({ name: 'three' })], { app, principal: alice });
  assert.equal(root.layer.querySelectorAll('dialog').length, 1);
  assert.equal(root.app.hasAttribute('inert'), true, 'the app is held while the sheet is up');
  // The queued one is cut first: it is never shown.
  secondCut.abort();
  assert.deepEqual(await second, {});
  firstCut.abort();
  assert.deepEqual(await first, {}, 'settles as a sheet closed without an answer');
  await ticks();
  // The next one in line is shown at once; nothing of the first two is.
  sheet(root).row('three');
  assert.equal(root.layer.querySelectorAll('dialog').length, 1);
  sheet(root).button('confirm').click();
  assert.deepEqual(await third, { three: {} });
  await ticks();
  assert.equal(root.layer.querySelectorAll('dialog').length, 0);
  assert.equal(root.app.hasAttribute('inert'), false, 'the app is released');
  // A signal that has already fired shows nothing at all.
  const done = new AbortController();
  done.abort();
  assert.deepEqual(await approver.decide([capRequest({ name: 'four' })], { app, principal: alice, signal: done.signal }), {});
  assert.equal(root.layer.querySelectorAll('dialog').length, 0);
  root.dispose();
});

test('shown is called once, when the sheet is put on the screen, not when it is queued behind another dialog, and before its delay starts', async () => {
  let t = 0;
  const { root, approver } = setup(() => t);
  const calls: string[] = [];
  const first = approver.decide([capRequest({ name: 'one' })], { app, principal: alice, shown: () => calls.push(`one at ${t}`) });
  t = 100;
  const second = approver.decide([capRequest({ name: 'two' })], { app, principal: alice, shown: () => calls.push(`two at ${t}`) });
  assert.deepEqual(calls, ['one at 0'], 'the queued sheet is not yet shown');
  t = 2000;
  key(d.window, sheet(root).dialog, 'Escape');
  await first;
  await ticks();
  assert.deepEqual(calls, ['one at 0', 'two at 2000']);
  // Its delay counts from no earlier than that moment: a press just after is too soon.
  t = 2100;
  sheet(root).button('confirm').click();
  await ticks();
  assert.equal(root.layer.querySelectorAll('dialog').length, 1, 'too soon after it was shown');
  t = 2600;
  sheet(root).button('confirm').click();
  assert.deepEqual(await second, { two: {} });
  assert.equal(calls.length, 2);
  root.dispose();
});

test('with appInfoInBrowser the sheet and the prompt say that answers are changed in App info, in your browser; without it, in App info', async () => {
  for (const [opts, ctxFlag, inBrowser] of [[{}, undefined, false], [{ appInfoInBrowser: true }, undefined, true], [{}, true, true]] as const) {
    const root = createHostRoot(d.container);
    const approver = createApprover(root, { activationDelayMs: 0, ...opts });
    const extra = ctxFlag === undefined ? {} : { appInfoInBrowser: ctxFlag };
    const where = inBrowser ? 'in App info, in your browser.' : 'in App info.';
    const pending = [
      approver.decide([capRequest()], { app, principal: alice, moment: 'load', ...extra }),
      approver.decide([capRequest({ name: 'notify', required: false })], { app, principal: alice, moment: 'ask', ...extra }),
      approver.decide([capRequest({ name: 'later' })], { app, principal: alice, moment: 'call', ...extra }),
    ];
    const texts = [
      () => sheet(root).dialog.querySelector('.oad-sheet-note')?.textContent ?? '',
      () => sheet(root).dialog.querySelector('.oad-sheet-lead')?.textContent ?? '',
      () => sheet(root).dialog.querySelector('.oad-small')?.textContent ?? '',
    ];
    for (let i = 0; i < 3; i++) {
      const text = texts[i]!();
      assert.ok(text.endsWith(where), `${i}: ${text}`);
      if (!inBrowser) assert.ok(!text.includes('browser'), text);
      key(d.window, sheet(root).dialog, 'Escape');
      await pending[i];
      await ticks();
    }
    root.dispose();
  }
});

test('a request of a part that came with the app\'s file says so beside the part\'s name; one found by the host says nothing more', async () => {
  const { root, approver } = setup();
  const carried = { ...capRequest({ name: 'notify', part: ['card'], required: false }), partCarried: true };
  const found = capRequest({ name: 'readThings', part: ['savings'] });
  // As the runtime itself marks it, when no host stands between it and the sheet.
  const marked = { ...capRequest({ name: 'tell', part: ['badge'], required: false }), carried: true as const };
  const pending = approver.decide([carried, found, marked], { app, principal: alice, moment: 'load' });
  const s = sheet(root);
  for (const k of ['card.notify', 'savings.readThings', 'badge.tell']) (s.row(k).querySelector('[data-action="details"]') as HTMLButtonElement | null)?.click();
  const ids = (k: string): string => s.row(k).querySelector('.oad-request-ids')?.textContent ?? '';
  assert.match(ids('card.notify'), /, asked by the included part card, which comes with this app's file/);
  assert.match(ids('badge.tell'), /, asked by the included part badge, which comes with this app's file/);
  assert.match(ids('savings.readThings'), /, asked by the included part savings(,|$)/);
  assert.doesNotMatch(ids('savings.readThings'), /comes with/);
  s.button('decline').click();
  await pending;
  root.dispose();
});
