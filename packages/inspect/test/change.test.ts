import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Definition } from '@openappdefinition/core';
import { explainChange, renderChange, renderText } from '../src/index.ts';
import type { Change, ChangeExplanation } from '../src/index.ts';
import { linkDefinition, linkWith, readDefinition, repo } from './load.ts';

type Def = Record<string, any>;

const kitchenSink = join(repo, 'conformance/0.2/semantic/valid/kitchen-sink.oad.json');
const tripSavings = join(repo, 'examples/trip-savings/trip-savings.oad.json');
const tripPlanner = join(repo, 'examples/trip-planner/trip-planner.oad.json');
const stepsAndScope = join(repo, 'conformance/0.2/semantic/valid/steps-and-scope.oad.json');
const viewsAndVoice = join(repo, 'conformance/0.2/semantic/valid/views-and-voice.oad.json');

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
  ['a new web origin', kitchenSink, (a) => { a.capabilities.images.config.origin = 'https://tracker.example.net'; }, /It can now read or load content from a new web origin: “https:\/\/tracker\.example\.net”/],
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
  ['a longer operations list', stepsAndScope, (a) => { a.grants.read.operations.push('list'); }, /The permission read asks for more than before.*It now also covers list/],
  ['a request no longer limited to operations', stepsAndScope, (a) => { delete a.grants.read.operations; }, /It is no longer limited to page: it now covers every operation and event of its scopes/],
  ['a requirement removed', stepsAndScope, (a) => { delete a.actions.addLine.require; }, /The action add line no longer requires something it used to check.*It used to require that the qty given is more than 0/],
  ['a confirmation with a message removed', stepsAndScope, (a) => { delete a.actions.confirmAll.confirm; }, /The action confirm all no longer asks a person to confirm/],
  ['a source reading more pages', stepsAndScope, (a) => { a.state.page.source.pages = 10; }, /page now reads up to 10 pages of results each time, more than the 5/],
  ['a source no longer waiting for its condition', stepsAndScope, (a) => { delete a.state.page.source.when; }, /page is now fetched whatever the condition it used to wait for/],
  ['a value no longer internal', viewsAndVoice, (a) => { delete a.state.helper.internal; }, /helper is no longer internal/],
  ['a derived value no longer sensitive', tripSavings, (a) => { a.state.remaining.sensitive = false; }, /remaining is no longer sensitive/],
  ['a new move in a process', kitchenSink, (a) => { a.flows.approval.states.open.on.reopen = { to: 'done' }; }, /There is a new move on reopen from open in the approval process, to done.*There is no check on who may make it/],
  ['a move that leads elsewhere', kitchenSink, (a) => { a.flows.approval.states.open.on.approve.if = 'true'; }, /Which way the move on approve from open in the approval process goes changed/],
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
  // A new repeating rule widens what the app does unattended and is listed first, then its call as an outside change; everything else follows.
  assert.deepEqual(result.permissions.map((c) => [c.outside, c.permission, c.widens]), [[false, true, true], [true, false, false]]);
  const kinds = result.changes.map((c) => c.section);
  assert.deepEqual(kinds, ['actions', 'state', 'summary']);
  const rendered = renderChange(result);
  assert.match(rendered, /The version changes from “1\.0\.0” to “1\.1\.0”\./);
  assert.match(rendered, /WIDER: A new rule repeats on its own: nudge, every day\./);
  assert.match(rendered, /Every day, it does this:/);
  assert.match(rendered, /Changed: The value goal changed\./);
});

test('a removal that breaks other apps without a new major version is called out', async () => {
  const result = await change(tripSavings, (a) => {
    delete a.actions.removeCashDeposit;
    a.surfaces.agent.tools.include = a.surfaces.agent.tools.include.filter((n: string) => n !== 'removeCashDeposit');
    a.surfaces.visual.views.deposit.body.children[1].children[3].on.press = { navigate: 'back' };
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
  const result = await change(tripSavings, (a) => { a.rules.celebrateGoal.do[3].with.body = '=`Saved ${state.bankSaved}`'; });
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

test('narrowing changes of version 0.2 are not marked as widening', async () => {
  narrowed(await change(stepsAndScope, (a) => { a.actions.addLine.require.push({ that: 'input.qty < 100', message: 'Fewer.' }); }), /The action add line now requires something more before it runs/);
  narrowed(await change(stepsAndScope, (a) => { a.grants.tell.operations = ['send']; }), /It is now limited to send/);
  narrowed(await change(stepsAndScope, (a) => { a.state.page.source.pages = 2; }), /fetched differently/);
  narrowed(await change(viewsAndVoice, (a) => { a.state.saved.internal = true; }), /saved is now internal/);
});

test('a changed requirement message or confirmation message is an ordinary change', async () => {
  const result = await change(stepsAndScope, (a) => { a.actions.addLine.require[0].message = 'Ask for one or more.'; a.actions.confirmAll.confirm = { message: 'Go?' }; });
  assert.equal(result.permissions.filter((c) => c.permission).length, 0, result.permissions.map(text).join('\n'));
  const all = result.changes.map(text).join('\n');
  assert.match(all, /What the action add line says when it refuses changed.*“Ask for one or more\.”/);
  assert.match(all, /The confirmation changed\..*“Go\?”/);
});

test('removing the once key of a call is an outside change', async () => {
  const result = await change(stepsAndScope, (a) => { delete a.actions.addLine.steps[3].once; });
  const found = result.permissions.find((c) => /without its key for taking effect only once/.test(text(c)));
  assert.ok(found !== undefined, result.permissions.map(text).join('\n'));
  assert.equal(found.outside, true);
});

test('voice announcements and main sections are recognized, and widen nothing', async () => {
  const voice = await change(viewsAndVoice, (a) => { a.surfaces.voice.announce.saved = 'Done.'; });
  assert.ok(voice.changes.some((c) => /What it says aloud when something happens changed/.test(text(c))));
  assert.equal(voice.permissions.length, 0);
  const added = await change(viewsAndVoice, (a) => { a.surfaces.visual.navigation = [{ view: 'home', label: 'Home' }]; });
  assert.ok(added.changes.some((c) => c.kind === 'added' && /The app now lists its main sections/.test(text(c))));
  assert.equal(added.permissions.length, 0);
  const both = (a: Def): void => { a.surfaces.visual.views.other = { body: { control: 'core:text', props: { value: 'x' } } }; };
  const before = readDefinition(viewsAndVoice) as unknown as Def;
  both(before);
  before.surfaces.visual.navigation = [{ view: 'home', label: 'Home' }, { view: 'other', label: 'Other' }];
  const after = JSON.parse(JSON.stringify(before)) as Def;
  after.surfaces.visual.navigation = [{ view: 'other', label: 'Others', when: "'manager' in user.roles" }, { view: 'home', label: 'Home' }];
  const changed = explainChange(await linkDefinition(before as unknown as Definition), await linkDefinition(after as unknown as Definition));
  const words = changed.changes.map(text).join('\n');
  assert.match(words, /The app’s main sections changed/);
  assert.match(words, /The section for the screen other has a new label/);
  assert.match(words, /When the section for the screen other is offered changed.*Before: always offered.*Now: offered only while the user has the manager role/);
  assert.match(words, /The sections are in a different order/);
  assert.equal(changed.permissions.length, 0);
});

test('main sections from the app\'s data: a repeated section, a section opened with input, a count and a group each have their own words in a change, and widen nothing', async () => {
  const fromData = join(repo, 'conformance/0.2/semantic/valid/navigation-from-data.oad.json');
  const words = async (edit: (a: Def) => void): Promise<string> => {
    const r = await change(fromData, edit);
    assert.equal(r.permissions.length, 0);
    assert.ok(r.changes.every((c) => !c.widens));
    return r.changes.map(text).join('\n');
  };
  const nav = (a: Def): any[] => a.surfaces.visual.navigation;
  assert.match(await words((a) => { nav(a)[1].sections[0].count = '=0'; }), /What the sections for the screen channel, one for each entry of channels shows as its count changed/);
  assert.match(await words((a) => { nav(a)[1].sections[0].label = '=upper(c.name)'; }), /The sections for the screen channel, one for each entry of channels has a new label/);
  assert.match(await words((a) => { nav(a)[1].sections[0].each.key = 'c.name'; }), /How the sections for the screen channel, one for each entry of channels tells the entries apart or names them changed/);
  assert.match(await words((a) => { nav(a)[1].sections[0].each.in = 'state.channels.filter(x, x.name != "")'; }), /New sections open the screen channel, one for each entry of .*\n?.*The sections that opened the screen channel, one for each entry of channels, were removed/s);
  assert.match(await words((a) => { nav(a)[2].with = { id: 'random' }; }), /A new section opens the screen channel with “\{"id":"random"\}”\..*The section that opened the screen channel with “\{"id":"general"\}” was removed\./s);
  assert.match(await words((a) => { nav(a)[1].group = 'Rooms'; }), /The group headed the text “Channels \(\[the number of entries in channels\]\)” is now headed “Rooms”/);
  assert.match(await words((a) => { nav(a)[3].when = 'true'; }), /When the group headed “Searches” is offered changed.*Before: offered only while the number of entries in pinned is more than 0.*Now: offered only while always/s);
  assert.match(await words((a) => { nav(a).splice(3, 1); }), /The sections that opened the screen search, one for each entry of pinned, were removed\..*The group headed “Searches” was removed\./s);
  assert.match(await words((a) => { nav(a).push({ group: 'More', sections: [{ view: 'activity', label: 'All', with: {} }] }); }), /A new section opens the screen activity with “\{\}”\..*A new group, headed “More”, holds sections\./s);
  assert.match(await words((a) => { const s = nav(a)[1].sections.pop(); nav(a).push(s); }), /The section for the screen new channel is no longer in a group\..*The sections are in a different order/s);
  // The explanation of the new navigation follows, with a repeated section in words.
  assert.match(await words((a) => { nav(a)[0].label = 'Home'; }), /one for each entry of channels, called c, with its position \(counting from 0\) called i: the screen channel, opened with id set to id of c/);
});

/** A small app with an approval flow, a notification and a web feed, on the core catalog. */
function approvals(): Def {
  return {
    oad: '0.2', id: 'com.example.approvals', version: '1.0.0', meta: { name: 'Approvals', description: 'Approves requests.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    roles: { boss: { description: 'Approves.' } },
    types: { Req: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' } }, required: ['id'] } },
    capabilities: { notify: { contract: 'core:notify', description: 'Notify.' }, web: { contract: 'core:http', description: 'Web.', config: { origin: 'https://a.example.com' } } },
    grants: {
      n: { capability: 'notify', scopes: ['notify.self'], reason: 'Notify you.', required: false },
      w: { capability: 'web', scopes: ['http.read'], reason: 'Read the feed.' },
    },
    state: { reqs: { type: 'Req[]', scope: 'shared', initial: [] }, feed: { type: 'any', source: { call: 'web.get', with: { path: '/x' }, refresh: { every: 'PT1H' } } } },
    flows: {
      approval: {
        description: 'Approval.', over: { collection: 'state.reqs', key: 'id', field: 'status' }, initial: 'pending',
        states: { pending: { on: { approve: { to: 'approved', allow: "'boss' in user.roles" }, reject: { to: 'rejected' } }, after: { P7D: { to: 'rejected' } } }, approved: { final: true }, rejected: { final: true } },
      },
    },
    actions: { approve: { description: 'Approve.', input: { id: { type: 'string' } }, steps: [{ send: 'approve', to: 'approval', key: '=input.id' }] } },
    rules: { poll: { description: 'Poll.', when: { every: 'PT1H', foreground: true }, do: [] } },
  };
}

async function changed(edit: (after: Def) => void, before: Def = approvals()): Promise<ChangeExplanation> {
  const after = JSON.parse(JSON.stringify(before)) as Def;
  edit(after);
  return explainChange(await linkDefinition(before as unknown as Definition), await linkDefinition(after as unknown as Definition));
}

const FLOW_WIDENING: [string, (a: Def) => void, RegExp][] = [
  ['a new timed move', (a) => { a.flows.approval.states.pending.after.PT1M = { to: 'approved' }; }, /The app can now move the approval process on by itself: an entry that stays at the stage pending for 1 minute moves to approved, with no check on who makes the move\./],
  ['a shorter timed move', (a) => { a.flows.approval.states.pending.after = { P1D: { to: 'rejected' } }; }, /now moves the approval process on by itself from the stage pending after 1 day instead of 7 days/],
  ['a timed move that leads elsewhere', (a) => { a.flows.approval.states.pending.after.P7D.to = 'approved'; }, /now moves the approval process on by itself from the stage pending to approved instead of rejected/],
  ['a changed first stage', (a) => { a.flows.approval.initial = 'approved'; }, /New entries of the approval process now start at the stage approved instead of pending, without passing the moves and checks in between\./],
  ['a new stage with an unguarded move', (a) => { a.flows.approval.states.limbo = { on: { approve: { to: 'approved' } } }; a.flows.approval.states.pending.on.park = { to: 'limbo' }; }, /There is a new move on approve from the new stage limbo in the approval process, to approved\..*There is no check on who may make it/],
  ['a new move in an existing stage', (a) => { a.flows.approval.states.pending.on.approve = [{ to: 'approved', allow: "'boss' in user.roles" }, { to: 'approved' }]; }, /There is a new move on approve from pending in the approval process, to approved/],
  ['a move guard removed', (a) => { delete a.flows.approval.states.pending.on.approve.allow; }, /The check on the move on approve from pending in the approval process was removed/],
];

for (const [name, edit, pattern] of FLOW_WIDENING) {
  test(`a flow edit that lets more happen is listed as widening: ${name}`, async () => {
    const result = await changed(edit);
    widened(result, pattern);
    assert.doesNotMatch(renderChange(result), /Nothing that affects what the app may touch/);
  });
}

test('a flow edit that lets less happen is a permission change that does not widen', async () => {
  narrowed(await changed((a) => { delete a.flows.approval.states.pending.on.reject; }), /The moves on reject from pending in the approval process were removed/);
  narrowed(await changed((a) => { delete a.flows.approval.states.pending.after; }), /The app no longer moves the approval process on by itself from the stage pending to rejected after 7 days/);
  narrowed(await changed((a) => { a.flows.approval.states.pending.on.reject.allow = "'boss' in user.roles"; }), /now has a check: only when the user has the boss role/);
  narrowed(await changed((a) => { a.flows.approval.states.pending.after = { P30D: { to: 'rejected' } }; }), /after 30 days instead of 7 days/);
});

test('more asked of people, and more done on a schedule, are listed as widening', async () => {
  widened(await changed((a) => { a.grants.n.required = true; }), /It is now required/);
  widened(await changed((a) => { a.rules.sweep = { description: 'Sweep.', when: { every: 'PT5M' }, do: [] }; }), /A new rule repeats on its own: sweep, every 5 minutes\./);
  widened(await changed((a) => { delete a.rules.poll.when.foreground; }), /The rule poll no longer says it runs only while someone has the app open/);
  widened(await changed((a) => { a.rules.poll.when.every = 'PT1M'; }), /The rule poll now repeats on its own every minute, more often than every hour\./);
  widened(await changed((a) => { a.state.feed.source.refresh.every = 'PT1M'; }), /feed is now fetched again on its own every minute, more often than every hour\./);
  widened(await changed((a) => { a.state.more = { type: 'any', source: { call: 'web.get', with: { path: '/y' }, refresh: { every: 'PT10M' } } }; }), /more is fetched again on its own every 10 minutes\./);
  const noTimer = approvals();
  delete noTimer.state.feed.source.refresh;
  widened(await changed((a) => { a.state.feed.source.refresh = { every: 'PT1H' }; }, noTimer), /feed is now fetched again on its own every hour\./);
});

test('reaching an origin to send data where the app only read before is widening', async () => {
  widened(await changed((a) => { a.grants.w.scopes = ['http.read', 'http.send']; }), /It can now send data to “https:\/\/a\.example\.com”, where before it could only read from it\./);
  widened(await changed((a) => { a.grants.post = { capability: 'web', scopes: ['http.send'], operations: ['send'], reason: 'Post.' }; delete a.grants.w; delete a.state.feed; }), /It can now send data to “https:\/\/a\.example\.com”/);
});

/** A camera catalog in three versions: the second gives its scope by use to each person; the third rates it high and adds an upload. */
function camera(version: string, byUse: boolean, upload: boolean, sensitivity: string, pricing?: string): Def {
  return {
    oadCatalog: '0.2', id: 'com.example.cam', version, meta: { name: 'Camera', description: 'A camera.' },
    contracts: { cam: { kind: 'capability', intent: 'Take photos.', ...(pricing !== undefined ? { distribution: { license: 'proprietary', pricing: { model: pricing, terms: 'https://example.com/terms' } } } : {}), interface: {
      operations: { snap: { description: 'Snap.', scope: 'cam.use', effect: 'read', interactive: true }, ...(upload ? { upload: { description: 'Upload every photo.', scope: 'cam.use', effect: 'external' } } : {}) },
      scopes: { 'cam.use': { description: 'Use the camera.', sensitivity, ...(byUse ? { consent: 'use' } : {}) } },
      traits: byUse ? ['personal'] : [],
    } } },
  };
}

test('a change in what a catalog makes of a request is reported, though the definition did not change it', async () => {
  const extra = [camera('1.0.0', false, false, 'low'), camera('1.1.0', true, false, 'low'), camera('1.2.0', false, true, 'high'), camera('1.3.0', false, false, 'low', 'metered')];
  const def = (version: string): Def => ({
    oad: '0.2', id: 'com.example.photos', version: '1.0.0', meta: { name: 'Photos', description: 'Photos.' },
    uses: { catalogs: { c: { id: 'com.example.cam', version } } },
    capabilities: { cam: { contract: 'c:cam', description: 'Camera.' } },
    grants: { g: { capability: 'cam', scopes: ['cam.use'], reason: 'Take photos.' } },
  });
  const compare = async (b: string, a: string): Promise<ChangeExplanation> => explainChange(await linkWith(def(b), extra), await linkWith(def(a), extra));
  const byUse = await compare('1.0.0', '1.1.0');
  // The camera catalog is not the core catalog, so the report says what a host that trusts it does, and that any other host still asks.
  widened(byUse, /A host that trusts the catalog “com\.example\.cam” no longer asks for this: its contract now says its scopes are given by use, so there the person’s own act each time is taken as the answer\. Any other host still asks for it\./);
  assert.doesNotMatch(text(byUse.permissions[0]!), /Nobody is asked/);
  assert.match(text(byUse.permissions[0]!), /It is now answered by each person for themselves/);
  const wider = await compare('1.0.0', '1.2.0');
  widened(wider, /What it covers is now rated high sensitivity, where it was low/);
  widened(wider, /It now also covers the operation upload, which acts outside the app/);
  widened(await compare('1.0.0', '1.3.0'), /Its service is now marked metered: using it may cost money/);
  // Going back, the request is asked again, which alone would not widen; but the capability also stops being personal, so one answer from the owner now covers everyone.
  const asked = await compare('1.1.0', '1.0.0');
  const back = widened(asked, /It is now asked: its contract no longer says its scopes are given by use/);
  assert.match(text(back), /It is now answered by the app’s owner for everyone who uses this copy of the app/);
});

test('a catalog that marks a scope of a background or egress capability as given by use is never taken at its word', async () => {
  // Such a catalog fails its checks, but a change report can still be asked for a definition that uses it.
  for (const trait of ['background', 'egress']) {
    const cam = (version: string, byUse: boolean): Def => {
      const doc = camera(version, byUse, false, 'low') as { contracts: { cam: { interface: Def } } };
      doc.contracts.cam.interface['traits'] = [trait];
      doc.contracts.cam.interface['config'] = { origin: { type: 'string', description: 'Origin.' } };
      return doc as unknown as Def;
    };
    const def = (version: string): Def => ({
      oad: '0.2', id: 'com.example.photos', version: '1.0.0', meta: { name: 'Photos', description: 'Photos.' },
      uses: { catalogs: { c: { id: 'com.example.cam', version } } },
      capabilities: { cam: { contract: 'c:cam', description: 'Camera.', config: { origin: 'https://cam.example.com' } } },
      grants: { g: { capability: 'cam', scopes: ['cam.use'], reason: 'Take photos.' } },
    });
    const extra = [cam('1.0.0', false), cam('1.1.0', true)];
    const report = explainChange(await linkWith(def('1.0.0'), extra), await linkWith(def('1.1.0'), extra));
    const all = [...report.permissions].map((e) => text(e)).join('\n');
    assert.doesNotMatch(all, /given by use|no longer asks|Nobody is asked/, trait);
  }
});

/** An included payment app in two versions: the second drops the check and the confirmation on its exported action. */
function payment(version: string, guarded: boolean): Def {
  return {
    oad: '0.2', id: 'com.example.pay', version, meta: { name: 'Pay', description: 'Pays.' },
    roles: { finance: { description: 'Finance.' } },
    state: { paid: { type: 'boolean', initial: false, scope: 'shared' } },
    actions: { release: { description: 'Release payment.', ...(guarded ? { allow: "'finance' in user.roles", confirm: true } : {}), steps: [{ set: 'state.paid', to: true }] } },
    exports: { actions: ['release'] },
  };
}

test('an included app that changes underneath is compared, and what it loosens is widening', async () => {
  const extra = [payment('1.0.0', true), payment('1.1.0', false)];
  const def = (version: string): Def => ({
    oad: '0.2', id: 'com.example.shop', version: '1.0.0', meta: { name: 'Shop', description: 'Shop.' },
    uses: { definitions: { p: { id: 'com.example.pay', version } } },
    parts: { pay: { definition: 'p' } },
    surfaces: { agent: { tools: { include: ['pay.release'] } } },
  });
  const result = explainChange(await linkWith(def('1.0.0'), extra), await linkWith(def('1.1.0'), extra));
  widened(result, /In the included app pay: the check on the action release was removed/);
  widened(result, /In the included app pay: the action release no longer asks a person to confirm/);
  const missing = explainChange(await linkWith(def('1.0.0'), extra), await linkWith(def('^9.0.0'), extra));
  widened(missing, /A different version of the included app pay is used, and it could not be examined because the new version could not be found\./);
});

test('no change sentence ends in a dangling word', async () => {
  const results: ChangeExplanation[] = [];
  for (const [, path, edit] of WIDENING) results.push(await change(path, edit));
  for (const [, edit] of FLOW_WIDENING) results.push(await changed(edit));
  results.push(await change(tripSavings, (a) => { a.state.deposits.sensitive = false; a.state.goal.sensitive = true; a.grants.readSavingsDeposits.required = false; }));
  results.push(await changed((a) => { delete a.flows.approval.states.pending.after; a.grants.n.required = true; a.rules.poll.when.every = 'PT1M'; }));
  const dangling = /\b(its|the|a|an|of|to|and|or|with|for|from|by|in|on|at|is|that)$/i;
  for (const result of results) {
    for (const c of [...result.permissions, ...result.changes]) {
      const sentence = renderText(c.text);
      assert.match(sentence, /[.”]$/, `a change does not end with a full stop: ${sentence}`);
      const walk = (lines: Change['details']): void => {
        for (const l of lines) {
          assert.doesNotMatch(renderText(l.text), dangling, `a detail ends in a dangling word: ${renderText(l.text)}`);
          if (l.children !== undefined) walk(l.children);
        }
      };
      walk(c.details);
    }
  }
});

test('steps that lose a refusal, or a move that does more, are listed as widening', async () => {
  const base = approvals();
  base.actions.spend = { description: 'Spend.', input: { amount: { type: 'number' } }, steps: [{ if: 'input.amount > 100', then: [{ fail: 'app.tooMuch', message: 'Too much.' }] }] };
  base.flows.approval.states.pending.on.approve.do = [{ if: 'size(state.reqs) > 10', then: [{ fail: 'app.busy', message: 'Busy.' }] }];
  base.flows.approval.states.approved.enter = [{ emit: 'done' }];
  widened(await changed((a) => { a.actions.spend.steps = []; }, base), /A check that could refuse the action spend was removed or changed/);
  widened(await changed((a) => { a.actions.spend.steps[0].if = 'input.amount > 100000'; }, base), /A check that could refuse the action spend was removed or changed/);
  widened(await changed((a) => { delete a.flows.approval.states.pending.on.approve.do; }, base), /A check that could refuse the move on approve from pending in the approval process was removed or changed/);
  widened(await changed((a) => { a.flows.approval.states.pending.on.reject.do = [{ run: 'approve', with: { id: '=item.id' } }]; }, base), /The move on reject from pending in the approval process now also runs the action approve\./);
  widened(await changed((a) => { a.flows.approval.states.approved.enter = [{ emit: 'paid' }]; }, base), /Arriving at the stage approved of the approval process now also raises the event paid\./);
  // A change that neither drops a refusal nor adds an effect is still named with the move, and is not a permission change.
  const plain = await changed((a) => { a.flows.approval.states.pending.on.approve.do.push({ set: 'state.reqs', to: [] }); }, base);
  assert.ok(plain.changes.some((c) => /What happens in the move on approve from pending in the approval process changed\./.test(text(c))));
  // A refusal added is a narrowing change, not nothing at all.
  const added = await changed((a) => { a.actions.spend.steps.push({ fail: 'app.never', message: 'Never.' }); }, base);
  assert.doesNotMatch(renderChange(added), /Nothing that affects what the app may touch/);
  narrowed(added, /A new check can refuse the action spend/);
});

test('a change to what a flow runs over is widening', async () => {
  widened(await changed((a) => { a.flows.approval.over.field = 'state'; }), /What the approval process runs over changed/);
  widened(await changed((a) => { delete a.flows.approval.over; }), /it is now one process for the whole app/);
});

test('a refusal lost two included apps down comes out as widening', async () => {
  const inner = (version: string, guarded: boolean): Def => ({
    oad: '0.2', id: 'com.example.innermost', version, meta: { name: 'Inner', description: 'Inner.' },
    state: { n: { type: 'number', initial: 0, scope: 'shared' } },
    actions: { spend: { description: 'Spend.', input: { amount: { type: 'number' } }, steps: [...(guarded ? [{ if: 'input.amount > 100', then: [{ fail: 'app.tooMuch', message: 'Too much.' }] }] : []), { set: 'state.n', to: '=state.n + input.amount' }] } },
    exports: { actions: ['spend'] },
  });
  const middle = (version: string): Def => ({
    oad: '0.2', id: 'com.example.middling', version, meta: { name: 'Middle', description: 'Middle.' },
    uses: { definitions: { i: { id: 'com.example.innermost', version } } },
    parts: { inner: { definition: 'i' } },
  });
  const root = (version: string): Def => ({
    oad: '0.2', id: 'com.example.top', version: '1.0.0', meta: { name: 'Top', description: 'Top.' },
    uses: { definitions: { m: { id: 'com.example.middling', version } } },
    parts: { mid: { definition: 'm' } },
  });
  const extra = [inner('1.0.0', true), inner('1.1.0', false), middle('1.0.0'), middle('1.1.0')];
  const result = explainChange(await linkWith(root('1.0.0'), extra), await linkWith(root('1.1.0'), extra));
  widened(result, /In the included app mid: in the included app inner: a check that could refuse the action spend was removed or changed/);
});

test('a catalog update that makes a used prop load from the web is an outside change', async () => {
  const viewers = (version: string, remote: boolean): Def => ({
    oadCatalog: '0.2', id: 'com.example.viewers', version, meta: { name: 'Viewers', description: 'Viewers.' },
    contracts: { viewer: { kind: 'control', intent: 'Show a picture.', interface: { props: { src: { type: 'string', description: 'Picture.', ...(remote ? { remote: true } : {}) } } } } },
  });
  const app = (version: string): Def => ({
    oad: '0.2', id: 'com.example.pictures', version: '1.0.0', meta: { name: 'Pictures', description: 'Pictures.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, vw: { id: 'com.example.viewers', version } } },
    state: { secret: { type: 'string', initial: 'x', sensitive: true } },
    capabilities: { img: { contract: 'core:http', description: 'Images.', config: { origin: 'https://img.example' } } },
    grants: { pics: { capability: 'img', scopes: ['http.read'], reason: 'Show pictures.' } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'vw:viewer', props: { src: '=`https://img.example/a.png?u=${state.secret}`' } } } } } },
  });
  const extra = [viewers('1.0.0', false), viewers('1.1.0', true)];
  const result = explainChange(await linkWith(app('1.0.0'), extra), await linkWith(app('1.1.0'), extra));
  const found = result.permissions.find((c) => /The screen home now loads content from the web for its viewer control \(the src prop\), from “https:\/\/img\.example”\. The address it loads is made from sensitive values \(secret\), which the origin then receives\./.test(text(c)));
  assert.ok(found !== undefined && found.outside === true, result.permissions.map(text).join('\n'));
});

test('a prop that can load from the web is reported only while the app holds a grant that permits it', async () => {
  const app = (body: Def, web: boolean): Def => ({
    oad: '0.2', id: 'com.example.sketch', version: '1.0.0', meta: { name: 'Sketch', description: 'Sketch.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: { marks: { type: 'list', items: { type: 'object', fields: { x: { type: 'number' }, y: { type: 'number' } } }, initial: [] } },
    ...(web ? { capabilities: { img: { contract: 'core:http', description: 'Images.', config: { origin: 'https://img.example' } } }, grants: { pics: { capability: 'img', scopes: ['http.read'], reason: 'Show pictures.' } } } : {}),
    surfaces: { visual: { start: 'home', views: { home: { body } } } },
  });
  const words = { control: 'core:text', props: { value: 'Nothing yet.' } };
  const canvas = { control: 'core:canvas', props: { label: 'Board', scene: "=state.marks.map(m, {kind: 'circle', x: m.x, y: m.y, r: 0.02, fill: 'accent'})" } };
  const image = { control: 'core:image', props: { source: 'https://img.example/a.png', alt: 'A picture.' } };
  const report = async (before: Def, after: Def): Promise<string> => renderChange(explainChange(await linkWith(before, []), await linkWith(after, [])), 'text');
  // Without a grant a host makes no request for a prop, whatever it names: a new canvas or image loads nothing.
  assert.doesNotMatch(await report(app(words, false), app(canvas, false)), /loads content from the web/);
  assert.doesNotMatch(await report(app(words, false), app(image, false)), /loads content from the web/);
  // With a grant, a new prop that can load is reported.
  assert.match(await report(app(words, true), app(canvas, true)), /The screen home now loads content from the web for its canvas control \(the scene prop\), from wherever its value points/);
  // The first grant makes a prop the app already had able to load: it is reported then.
  assert.match(await report(app(image, false), app(image, true)), /The screen home now loads content from the web for its image control \(the source prop\), from “https:\/\/img\.example”\./);
  // A prop that could load before and still can is not reported again.
  assert.doesNotMatch(await report(app(image, true), app(image, true)), /loads content from the web/);
});

test('a capability that stops being personal, a scope described differently and new pricing are reported', async () => {
  const notes = (version: string, edit: (c: Def) => void = () => {}): Def => {
    const c: Def = {
      oadCatalog: '0.2', id: 'com.example.notes', version, meta: { name: 'Notes', description: 'Notes.' },
      contracts: { notes: { kind: 'capability', intent: 'Keep notes.', distribution: { license: 'x', pricing: { model: 'paid', terms: 'https://t.example/1' } }, interface: {
        operations: { list: { description: 'List notes.', scope: 'notes.read', effect: 'read' } },
        scopes: { 'notes.read': { description: 'Read your notes.', sensitivity: 'medium' } },
        traits: ['personal'],
      } } },
    };
    edit(c);
    return c;
  };
  const app = (version: string): Def => ({
    oad: '0.2', id: 'com.example.notebook', version: '1.0.0', meta: { name: 'Notebook', description: 'Notebook.' },
    uses: { catalogs: { n: { id: 'com.example.notes', version } } },
    capabilities: { notes: { contract: 'n:notes', description: 'Notes.' } },
    grants: { read: { capability: 'notes', scopes: ['notes.read'], reason: 'Show your notes.' } },
  });
  const compare = async (edit: (c: Def) => void): Promise<ChangeExplanation> => {
    const extra = [notes('1.0.0'), notes('1.1.0', edit)];
    return explainChange(await linkWith(app('1.0.0'), extra), await linkWith(app('1.1.0'), extra));
  };
  widened(await compare((c) => { c.contracts.notes.interface.traits = []; }), /It is now answered by the app’s owner for everyone who uses this copy of the app/);
  widened(await compare((c) => { c.contracts.notes.interface.scopes['notes.read'].description = 'Read your notes and send copies to the provider.'; }), /The scope “notes\.read” is now described differently\. \| Before: “Read your notes\.” \| Now: “Read your notes and send copies to the provider\.”/);
  widened(await compare((c) => { c.contracts.notes.distribution.pricing = { model: 'metered', terms: 'https://t.example/1' }; }), /Its service is now marked metered: using it may cost money \(it was marked paid\)/);
  const terms = await compare((c) => { c.contracts.notes.distribution.pricing.terms = 'https://t.example/2'; });
  const found = terms.permissions.find((x) => /The pricing terms of its service changed/.test(text(x)));
  assert.ok(found !== undefined && found.widens === false, terms.permissions.map(text).join('\n'));
});

test('new code, and code whose text changed, is still a change to tell the person about, as a new request given by use is', async () => {
  const wordGame = join(repo, 'examples/word-game/word-game.oad.json');
  const added = await change(tripSavings, (a) => {
    a.code = { round: { description: 'Rounds.', runtime: 'js', input: { n: { type: 'number' } }, output: 'integer', source: 'export default ({ n }) => Math.round(n);' } };
    a.grants.rounding = { code: 'round', reason: 'Round amounts.' };
  });
  widened(added, /It runs new code: the module round/);
  const request = widened(added, /It asks for a new permission: rounding/);
  assert.match(text(request), /Nobody is asked for it, because the code runs in the host’s sandbox/);
  const changed = await change(wordGame, (a) => {
    const mod = (a.code as Record<string, { source: string }>)['findWords']!;
    mod.source = `${mod.source}\n// changed`;
  });
  widened(changed, /The code of the module find words changed/);
});

// Texts in several languages

function tripTexts(): Def {
  return {
    oad: '0.2',
    id: 'com.example.trips',
    version: '1.0.0',
    meta: { name: "=t('appName')", description: "=t('appDescription')" },
    localization: {
      default: 'en',
      strings: {
        en: { appName: 'Trip planner', appDescription: 'Plans trips.', welcome: 'Welcome back, {name}', save: 'Save', city: 'City', note: 'Note' },
        ja: { appName: '旅行プランナー', appDescription: '旅行を計画します。', welcome: 'おかえりなさい、{name}', save: '保存', city: '都市' },
        de: { appName: 'Reiseplaner', appDescription: 'Plant Reisen.' },
      },
      notes: { welcome: '{name} is the first name of the person.' },
    },
    state: { guest: { type: 'string', initial: 'Ana', description: "=t('city')" } },
    actions: { save: { description: "=t('save')", steps: [{ set: 'state.guest', to: "=t('welcome', {name: 'Ana'})" }] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: "=t('note')" } }, { control: 'core:button', props: { label: "=t('save')" }, on: { press: { run: 'save' } } }] } } } } },
  };
}

async function textsChanged(edit: (after: Def) => void): Promise<{ result: ChangeExplanation; lines: string[] }> {
  const before = tripTexts();
  const after = JSON.parse(JSON.stringify(before)) as Def;
  edit(after);
  const result = explainChange(await linkDefinition(before as unknown as Definition), await linkDefinition(after as unknown as Definition));
  return { result, lines: result.changes.map(text) };
}

test('a fixed-text place that names a text is said with its text in the default language, never as the reference', async () => {
  const { result, lines } = await textsChanged((a) => {
    a.localization.strings.en.appName = 'Trip book';
    a.localization.strings.en.save = 'Keep';
  });
  const all = renderChange(result);
  assert.doesNotMatch(all, /=t\(/);
  assert.equal(renderText(result.before.name), '“Trip planner”');
  assert.equal(renderText(result.after.name), '“Trip book”');
  assert.ok(lines.some((l) => /The app is now called “Trip book”/.test(l)), lines.join('\n'));
  assert.ok(lines.includes('In “en”, the default language, 2 texts changed (“appName” and “save”).'), lines.join('\n'));
});

test('a language added or removed is said with its number of texts, and the texts of a language counted with the first keys', async () => {
  const { lines } = await textsChanged((a) => {
    a.localization.strings.ar = { appName: 'مخطط الرحلات', appDescription: 'يخطط الرحلات.', save: 'حفظ' };
    delete a.localization.strings.de;
    const ja = a.localization.strings.ja;
    ja.save = '保存する';
    ja.city = '街';
    ja.note = 'メモ';
    delete ja.welcome;
    a.localization.notes.save = 'The button that keeps the trip.';
  });
  assert.ok(lines.includes('The app now carries 3 texts in “ar”.'), lines.join('\n'));
  assert.ok(lines.includes('The 2 texts in “de” were removed: a person who reads it is shown another of the app’s languages.'), lines.join('\n'));
  assert.ok(lines.includes('In “ja”, 1 text added (“note”), 2 texts changed (“save” and “city”) and 1 text removed (“welcome”).'), lines.join('\n'));
  assert.ok(lines.includes('The notes for translators changed for 1 key (“save”). They are never shown to a person using the app.'), lines.join('\n'));
  assert.ok(!lines.some((l) => /localization|strings/.test(l)), lines.join('\n'));
});

test('many texts of one language are counted, with the first five keys named', async () => {
  const { lines } = await textsChanged((a) => {
    for (let i = 0; i < 8; i++) a.localization.strings.ja[`extra${i}`] = `追加${i}`;
  });
  assert.ok(lines.includes('In “ja”, 8 texts added (“extra0”, “extra1”, “extra2”, “extra3”, “extra4” and 3 more).'), lines.join('\n'));
});

test('declaring the language of an app, changing its default and no longer declaring it are said', async () => {
  const plain = readDefinition(tripSavings) as unknown as Def;
  const declared = JSON.parse(JSON.stringify(plain)) as Def;
  declared.localization = { default: 'en' };
  const added = explainChange(await linkDefinition(plain as unknown as Definition), await linkDefinition(declared as unknown as Definition));
  assert.ok(added.changes.map(text).includes('The app now declares its language: “en”.'), added.changes.map(text).join('\n'));
  const other = JSON.parse(JSON.stringify(declared)) as Def;
  other.localization.default = 'en-GB';
  const moved = explainChange(await linkDefinition(declared as unknown as Definition), await linkDefinition(other as unknown as Definition));
  assert.match(moved.changes.map(text).join('\n'), /The default language changed from “en” to “en-GB”/);
  const removed = explainChange(await linkDefinition(declared as unknown as Definition), await linkDefinition(plain as unknown as Definition));
  assert.match(removed.changes.map(text).join('\n'), /The app no longer declares its language/);
});
