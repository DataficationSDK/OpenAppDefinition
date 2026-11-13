import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Definition } from '@openappdefinition/core';
import { explainChange, renderChange, renderText } from '../src/index.ts';
import type { Change, ChangeExplanation } from '../src/index.ts';
import { linkDefinition, readDefinition, repo } from './load.ts';

type Def = Record<string, any>;

const kitchenSink = join(repo, 'conformance/0.1/semantic/valid/kitchen-sink.oad.json');
const tripSavings = join(repo, 'examples/trip-savings/trip-savings.oad.json');
const tripPlanner = join(repo, 'examples/trip-planner/trip-planner.oad.json');

async function change(path: string, edit: (after: Def, before: Def) => void): Promise<ChangeExplanation> {
  const before = readDefinition(path) as unknown as Def;
  const after = JSON.parse(JSON.stringify(before)) as Def;
  edit(after, before);
  return explainChange(await linkDefinition(before as unknown as Definition), await linkDefinition(after as unknown as Definition));
}

function text(c: Change): string {
  const out: string[] = [renderText(c.text)];
  const walk = (lines: Change['details']): void => {
    for (const l of lines) {
      out.push(renderText(l.text));
      if (l.children !== undefined) walk(l.children);
    }
  };
  walk(c.details);
  return out.join(' | ');
}

function widened(result: ChangeExplanation, pattern: RegExp): Change {
  const found = result.permissions.find((c) => pattern.test(text(c)));
  assert.ok(found !== undefined, `no permission change matching ${pattern}; got:\n${result.permissions.map(text).join('\n')}`);
  assert.equal(found.widens, true, `${pattern} should be marked as widening`);
  assert.equal(found.permission, true);
  return found;
}

function narrowed(result: ChangeExplanation, pattern: RegExp): Change {
  const found = result.permissions.find((c) => pattern.test(text(c)));
  assert.ok(found !== undefined, `no permission change matching ${pattern}; got:\n${result.permissions.map(text).join('\n')}`);
  assert.equal(found.widens, false, `${pattern} should not be marked as widening`);
  return found;
}

test('an unchanged definition has no changes', async () => {
  const result = await change(kitchenSink, () => {});
  assert.equal(result.permissions.length, 0);
  assert.equal(result.changes.length, 0);
  assert.match(renderChange(result), /Nothing that affects what the app may touch, what it does outside, or who may make it act, has changed\./);
});

const WIDENING: [string, string, (after: Def, before: Def) => void, RegExp][] = [
  ['a new grant request', kitchenSink, (a) => { a.grants.more = { capability: 'store', scopes: ['store.read'], reason: 'More.' }; }, /It asks for a new permission: more\./],
  ['a widened scope', tripSavings, (a) => { a.grants.readSavingsDeposits.scopes.push('balance.read'); }, /now also covers “balance\.read”.*Sensitivity: high/],
  ['a removed condition', kitchenSink, (a) => { delete a.grants.items.where; }, /Its condition was removed/],
  ['a rewritten condition', kitchenSink, (a) => { a.grants.items.where = 'default(input.max, 10) <= 500'; }, /Its condition changed/],
  ['a raised rate', kitchenSink, (a) => { a.grants.items.rate = { count: 1000, per: 'PT1H' }; }, /How often it may be used changed/],
  ['a removed rate', kitchenSink, (a) => { delete a.grants.items.rate; }, /How often it may be used changed.*no limit/],
  ['a longer duration', kitchenSink, (a) => { a.grants.images.duration = 'P1Y'; }, /How long it may be kept changed/],
  ['a removed duration', kitchenSink, (a) => { delete a.grants.images.duration; }, /How long it may be kept changed/],
  ['a part’s narrowing removed', kitchenSink, (a) => { delete a.parts.budget.grants.sendAlerts; }, /The permission send alerts \(for the included app budget\) asks for more than before/],
  ['a part’s request no longer declined', kitchenSink, (a) => { delete a.parts.budget.grants.scoring; }, /It no longer declines the permission scoring \(for the included app budget\)/],
  ['a new outside service', kitchenSink, (a) => { a.capabilities.extra = { contract: 't:alerts', description: 'More alerts.' }; }, /It now uses a new outside service: extra/],
  ['a changed contract', kitchenSink, (a) => { a.capabilities.alerts.contract = 't:store'; }, /now uses a different contract/],
  ['changed settings of a service', kitchenSink, (a) => { a.capabilities.store.config = { collection: 'everything' }; }, /is set up differently/],
  ['a new web origin', kitchenSink, (a) => { a.capabilities.images.config.origin = 'https://tracker.example.net'; }, /It may now contact a new web origin: “https:\/\/tracker\.example\.net”/],
  ['new code', kitchenSink, (a) => { a.code.extra = { description: 'More.', runtime: 'js', source: 'export default () => 1;' }; a.grants.extraCode = { code: 'extra', reason: 'Run it.' }; }, /It runs new code: the module extra/],
  ['changed code', kitchenSink, (a) => { a.code.score.source = 'export default function () { return 1; }'; }, /The code of the module score changed/],
  ['raised code limits', kitchenSink, (a) => { a.code.score.limits = { timeMs: 5000 }; }, /The limits on the module score were raised/],
  ['an action newly given to agents', kitchenSink, (a) => { a.surfaces.agent.tools.exclude = []; }, /Agents can now call the action clear done/],
  ['an internal action made public', kitchenSink, (a) => { delete a.actions.notify.internal; }, /The action notify was only for the app’s own steps; people and agents can now start it/],
  ['an agent surface added', kitchenSink, (a, b) => { delete b.surfaces.agent; }, /It can now be used by AI agents/],
  ['confirmation removed', kitchenSink, (a) => { delete a.actions.approve.confirm; }, /The action approve no longer asks a person to confirm/],
  ['a guard removed', kitchenSink, (a) => { delete a.actions.submit.allow; }, /The check on the action submit was removed/],
  ['a guard rewritten', kitchenSink, (a) => { a.actions.submit.allow = 'input.amount > -1000'; }, /The check on the action submit changed/],
  ['a guard on a move removed', kitchenSink, (a) => { delete a.flows.approval.states.open.on.approve.allow; }, /The check on the move on approve from open in the approval process was removed/],
  ['a value no longer sensitive', tripSavings, (a) => { a.state.deposits.sensitive = false; }, /deposits is no longer marked sensitive/i],
  ['a value newly shared', tripSavings, (a) => { a.state.goal.scope = 'shared'; }, /goal is now shared/i],
  ['a value newly readable by agents', kitchenSink, (a) => { a.surfaces.agent.resources.include.push('draft'); }, /Agents can now read draft/],
  ['an event newly told to agents', kitchenSink, (a) => { a.surfaces.agent.events.include.push('itemsChanged'); }, /Agents can now be told about the event items changed/],
  ['an included app no longer pinned', tripPlanner, (a) => { delete a.uses.definitions.tripSavings.digest; }, /no longer pinned to exact content/],
  ['a new included app', kitchenSink, (a, b) => { delete b.parts; delete b.uses.definitions; b.exports = {}; b.state.budgetLeft = { type: 'number', initial: 0 }; b.actions.deposit.steps = []; delete b.rules.onBudget; b.surfaces.visual.views.home.body.children.pop(); }, /It now includes another app: budget/],
];

for (const [name, path, edit, pattern] of WIDENING) {
  test(`widening change is listed first and marked: ${name}`, async () => {
    const result = await change(path, edit);
    widened(result, pattern);
    // Widening changes come before any other permission change.
    const firstNarrow = result.permissions.findIndex((c) => !c.widens);
    const lastWide = result.permissions.map((c) => c.widens).lastIndexOf(true);
    assert.ok(firstNarrow === -1 || lastWide < firstNarrow);
    const rendered = renderChange(result, 'text');
    const touch = rendered.indexOf('WHAT IT MAY TOUCH');
    const other = rendered.indexOf('OTHER CHANGES');
    assert.ok(touch >= 0 && other > touch);
    assert.ok(rendered.slice(touch, other).includes('WIDER:'));
  });
}

test('narrowing changes are listed with the permission changes, not as widening', async () => {
  narrowed(await change(kitchenSink, (a) => { delete a.grants.tell; delete a.capabilities.alerts; }), /It no longer asks for the permission tell/);
  narrowed(await change(kitchenSink, (a) => { a.grants.items.rate = { count: 1, per: 'P1D' }; }), /How often it may be used changed/);
  narrowed(await change(kitchenSink, (a) => { a.actions.submit.confirm = true; }), /The action submit now asks a person to confirm/);
  narrowed(await change(kitchenSink, (a) => { a.parts.budget.grants.sendAlerts = false; }), /It now declines the permission send alerts/);
  narrowed(await change(kitchenSink, (a) => { a.grants.tell.required = false; }), /It is now optional/);
  narrowed(await change(kitchenSink, (a) => { a.grants.tell.where = "input.text != ''"; }), /It now applies only when/);
});

test('other changes are explained in the same plain language, most important first', async () => {
  const result = await change(tripSavings, (a) => {
    a.version = '1.1.0';
    a.meta.description = 'Now with more.';
    a.state.goal.initial = 6000;
    a.rules.nudge = { description: 'Nudge you daily.', when: { every: 'P1D' }, do: [{ call: 'notify.send', with: { title: 'Save!', body: 'Put a little aside today.' } }] };
    a.actions.setGoal.description = 'Change the goal.';
  });
  // The new rule's call is an outside change, listed first; everything else follows.
  assert.deepEqual(result.permissions.map((c) => [c.outside, c.permission]), [[true, false]]);
  const kinds = result.changes.map((c) => c.section);
  assert.deepEqual(kinds, ['rules', 'actions', 'state', 'summary']);
  const rendered = renderChange(result);
  assert.match(rendered, /The version changes from “1\.0\.0” to “1\.1\.0”\./);
  assert.match(rendered, /Added: A new rule acts on its own: nudge\./);
  assert.match(rendered, /Every day, it does this:/);
  assert.match(rendered, /Changed: The value goal changed\./);
});

test('a removal that breaks other apps without a new major version is called out', async () => {
  const result = await change(tripSavings, (a) => {
    delete a.actions.removeCashDeposit;
    a.surfaces.agent.tools.include = a.surfaces.agent.tools.include.filter((n: string) => n !== 'removeCashDeposit');
    a.surfaces.visual.views.home.body.children[6].children[1].slots.cell.on.press = { navigate: 'back' };
  });
  assert.match(renderChange(result), /That needs a new major version, but the major version did not go up\./);
});

test('changes to an action’s steps show what it did before and what it does now', async () => {
  const result = await change(tripSavings, (a) => {
    a.actions.addCashDeposit.steps.push({ call: 'notify.send', with: { title: 'Cash added', body: 'Thanks.' } });
  });
  const c = result.changes.find((x) => x.section === 'actions')!;
  const details = c.details.map((d) => renderText(d.text));
  assert.ok(details.includes('It now calls notify to send.'));
  assert.ok(details.includes('Its steps changed.'));
});

test('change explanations are deterministic and render in Markdown', async () => {
  const a = renderChange(await change(kitchenSink, (x) => { delete x.grants.items.where; }), 'markdown');
  const b = renderChange(await change(kitchenSink, (x) => { delete x.grants.items.where; }), 'markdown');
  assert.equal(a, b);
  assert.match(a, /^# Changes to “Semantic fixture”/);
  assert.match(a, /\*\*Wider\*\*: The permission items asks for more than before\./);
});

// Outside effects within permissions the app already asks for.

const SEND_DEPOSITS = { call: 'notify.send', with: { title: 'x', body: '=json(state.deposits)' } };

function outside(result: ChangeExplanation): Change[] {
  return result.permissions.filter((c) => c.outside);
}

function headline(result: ChangeExplanation): string {
  return renderChange(result, 'text').split('\n').filter((l) => /Nothing that affects/.test(l)).join('\n');
}

test('a new call that sends a sensitive value is listed first, and the headline does not say nothing changed', async () => {
  const result = await change(tripSavings, (a) => { a.actions.setGoal.steps.push(SEND_DEPOSITS); });
  const [c] = outside(result);
  assert.ok(c !== undefined);
  assert.equal(c.kind, 'added');
  assert.equal(c.permission, false);
  assert.equal(c.widens, false);
  assert.equal(renderText(c.text), 'the action set goal now calls notify to send, which acts outside the app. Its inputs include information marked sensitive: deposits.');
  assert.equal(headline(result), '');
  const rendered = renderChange(result, 'text');
  assert.match(rendered, /WHAT IT MAY TOUCH AND WHAT IT DOES OUTSIDE \(1\)\n-+\n\n- NEW OUTSIDE ACTION: The action set goal now calls notify to send/);
  assert.match(rendered, /1 change alters what it does outside the app through permissions it already asks for\. Read these first\./);
});

test('a new rule that sends a sensitive value is an outside change', async () => {
  const result = await change(tripSavings, (a) => { a.rules.keepPosted = { description: 'Keeps you posted.', when: { every: 'PT1H' }, do: [SEND_DEPOSITS] }; });
  const [c] = outside(result);
  assert.equal(renderText(c!.text), 'the rule keep posted now calls notify to send, which acts outside the app. Its inputs include information marked sensitive: deposits.');
  assert.equal(headline(result), '');
});

test('fetching a sensitive value with different inputs is an outside change', async () => {
  const result = await change(tripSavings, (a) => { a.state.deposits.source.with.direction = 'any'; });
  const [c] = outside(result);
  assert.equal(c!.kind, 'changed');
  assert.equal(renderText(c!.text), 'the value deposits is now fetched differently (different inputs): it asks bank to list transactions, which only reads. The value it fetches is marked sensitive.');
  assert.match(renderChange(result), /CHANGED OUTSIDE ACTION: The value deposits is now fetched differently/);
  assert.equal(result.changes.length, 0, 'the source change is not listed twice');
});

test('a new or changed refresh is an outside change', async () => {
  const result = await change(tripSavings, (a) => { a.state.deposits.source.refresh.every = 'PT1M'; });
  assert.match(renderText(outside(result)[0]!.text), /fetched differently \(at different times\)/);
});

test('a new call that reads no sensitive value says nothing about sensitivity', async () => {
  const result = await change(tripSavings, (a) => { a.actions.setGoal.steps.push({ call: 'notify.send', with: { title: 'Goal changed', body: '=`New goal: ${input.amount}`' } }); });
  const [c] = outside(result);
  assert.equal(renderText(c!.text), 'the action set goal now calls notify to send, which acts outside the app.');
});

test('a call whose input changes from fixed text to a calculation over sensitive data names the sensitive entry', async () => {
  const result = await change(tripSavings, (a) => { a.rules.celebrateGoal.do[2].with.body = '=`Saved ${state.bankSaved}`'; });
  const [c] = outside(result);
  assert.equal(c!.kind, 'changed');
  assert.equal(renderText(c!.text), 'the rule celebrate goal now calls notify to send with different inputs, which acts outside the app. Its inputs include information marked sensitive: deposits (through bank saved).');
  assert.deepEqual(c!.details.map((d) => renderText(d.text)), ['Now:', 'Before:']);
});

test('sensitive data reached through a local name is still named', async () => {
  const result = await change(tripSavings, (a) => {
    a.actions.setGoal.steps.push({ run: 'addCashDeposit', with: { amount: '=state.bankSaved' }, as: 'copied' }, { call: 'notify.send', with: { title: 'x', body: '=copied' } });
  });
  assert.match(renderText(outside(result)[0]!.text), /marked sensitive: deposits \(through bank saved\)\.$/);
});

test('a new call in a process move or in a screen handler is an outside change', async () => {
  const flow = await change(kitchenSink, (a) => { a.flows.approval.states.open.on.approve.do.push({ call: 'alerts.send', with: { text: '=item.note' } }); });
  assert.equal(renderText(outside(flow)[0]!.text), 'the approval process, on the move on approve from open, now calls alerts to send, which acts outside the app.');
  const view = await change(kitchenSink, (a) => { a.surfaces.visual.views.home.body.children[1].on.press.push({ call: 'alerts.send', with: { text: 'Pressed' } }); });
  assert.equal(renderText(outside(view)[0]!.text), 'the screen home now calls alerts to send, which acts outside the app.');
  const write = await change(kitchenSink, (a) => { a.actions.startTour.steps.push({ call: 'store.save', with: { item: { id: 'a', name: 'b' } } }); });
  assert.equal(renderText(outside(write)[0]!.text), 'the action start tour now calls store to save, which changes data held by store.');
});

test('a call to a different operation in the same place is a changed outside action', async () => {
  const result = await change(kitchenSink, (a) => { a.actions.remind.steps[0] = { call: 'store.save', with: { item: { id: 'a', name: 'b' } } }; });
  assert.match(renderText(outside(result)[0]!.text), /now calls store to save instead of clock to wake, which changes data held by store\./);
});

test('removing a call, or editing only steps that call nothing, is not an outside change', async () => {
  const removed = await change(tripSavings, (a) => { a.rules.celebrateHalfway.do.splice(2, 1); });
  assert.equal(outside(removed).length, 0);
  assert.match(headline(removed), /Nothing that affects what the app may touch or what it does outside has changed\./);
  const plainEdit = await change(tripSavings, (a) => { a.actions.setGoal.steps[0].to = '=input.amount * 2'; });
  assert.equal(outside(plainEdit).length, 0);
  assert.equal(plainEdit.permissions.length, 0);
  const codeInput = await change(kitchenSink, (a) => { a.actions.submit.steps[1].with.amount = '=input.amount * 2'; });
  assert.equal(outside(codeInput).length, 0, 'code has no authority of its own');
});

test('outside changes come after widening ones and before other permission changes', async () => {
  const result = await change(kitchenSink, (a) => {
    a.grants.tell.required = false;
    a.actions.startTour.steps.push({ call: 'alerts.send', with: { text: 'Welcome' } });
    delete a.grants.items.where;
  });
  assert.deepEqual(result.permissions.map((c) => (c.widens ? 'wider' : c.outside ? 'outside' : 'other')), ['wider', 'outside', 'other']);
  const rendered = renderChange(result, 'text');
  assert.ok(rendered.indexOf('WIDER:') < rendered.indexOf('NEW OUTSIDE ACTION:'));
  assert.ok(rendered.indexOf('NEW OUTSIDE ACTION:') < rendered.indexOf('CHANGED: The permission tell'));
});
