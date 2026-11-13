import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { locate } from '../src/index.ts';
import type { Located } from '../src/index.ts';

const fixtures = new URL('../../../conformance/0.2/', import.meta.url);

function fixture(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, fixtures), 'utf8'));
}

function byPointer(found: Located[]): Map<string, Located> {
  return new Map(found.map((item) => [item.pointer, item]));
}

test('locate finds expressions, paths and dynamic values in action steps', () => {
  const found = byPointer(locate('definition', fixture('definitions/valid/steps.oad.json')));
  const expect = (pointer: string, kind: Located['kind'], value?: unknown): void => {
    const item = found.get(pointer);
    assert.ok(item, `nothing located at ${pointer}`);
    assert.equal(item.kind, kind, `kind at ${pointer}`);
    if (value !== undefined) assert.deepEqual(item.value, value);
  };
  expect('/state/items/initial', 'dynamic', []);
  expect('/actions/addItem/steps/0/append', 'path', 'state.items');
  expect('/actions/addItem/steps/0/value', 'dynamic');
  expect('/actions/addItem/steps/1/set', 'path', 'state.lastError');
  expect('/actions/addItem/steps/1/to', 'dynamic', null);
  expect('/actions/addItem/steps/4/return', 'dynamic');
  expect('/actions/clearDone/steps/0/where', 'expression', 'item.done');
  expect('/actions/markAllDone/steps/0/where', 'expression', '!item.done');
  expect('/actions/markAllDone/steps/1/patch', 'path', 'state.settings');
  expect('/actions/recalculate/steps/1/each', 'expression', 'state.items');
  expect('/actions/recalculate/steps/1/do/0/with', 'dynamic');
  expect('/actions/recalculate/steps/1/do/0/onError/0/to', 'dynamic', '=error.message');
  expect('/actions/checkOut/allow', 'expression', 'size(state.items) > 0');
  expect('/actions/checkOut/steps/0/if', 'expression', 'state.total <= 0');
  expect('/actions/checkOut/steps/0/then/0/message', 'dynamic');
  expect('/actions/checkOut/steps/0/else/0/with', 'dynamic');
  expect('/actions/checkOut/steps/0/else/1/onError/0/to', 'dynamic', '==notification failed');
  // Dynamic values are reported whole, not walked into.
  assert.equal(found.has('/actions/addItem/steps/0/value/id'), false);
  // Names, descriptions and code source are not expressions.
  assert.equal(found.has('/actions/addItem/description'), false);
  assert.equal(found.has('/code/roundPrice/source'), false);
  assert.equal(found.has('/actions/addItem/steps/2/run'), false);
});

test('locate finds expressions across state, rules and flows', () => {
  const state = byPointer(locate('definition', fixture('definitions/valid/state-kinds.oad.json')));
  assert.equal(state.get('/state/saved/derive')?.kind, 'expression');
  assert.equal(state.get('/state/deposits/source/with')?.kind, 'dynamic');
  assert.equal(state.get('/capabilities/bank/config')?.kind, 'dynamic');
  assert.equal(state.get('/state/startedAt/initial')?.value, '=env.now');

  const rules = byPointer(locate('definition', fixture('definitions/valid/rules.oad.json')));
  assert.equal(rules.get('/rules/celebrateGoal/when/becomes')?.kind, 'expression');
  assert.equal(rules.get('/rules/celebrateGoal/if')?.kind, 'expression');
  assert.equal(rules.get('/rules/logGoalChange/when/changes')?.kind, 'path');
  assert.equal(rules.has('/rules/weeklyReminder/when/every'), false);

  const flows = byPointer(locate('definition', fixture('definitions/valid/flows.oad.json')));
  assert.equal(flows.get('/flows/approval/over/collection')?.kind, 'path');
  assert.equal(flows.get('/flows/approval/states/draft/on/submit/0/if')?.kind, 'expression');
  assert.equal(flows.get('/flows/approval/states/managerReview/on/approve/allow')?.kind, 'expression');
  assert.equal(flows.get('/flows/approval/states/managerReview/after/P3D/do/0/value')?.kind, 'dynamic');
  assert.equal(flows.get('/flows/onboarding/states/tips/exit/0/set')?.kind, 'path');
});

test('locate walks visual nodes, handlers, slots, fallbacks and parts', () => {
  const visual = byPointer(locate('definition', fixture('definitions/valid/visual.oad.json')));
  const body = '/surfaces/visual/views/home/body';
  assert.equal(visual.get('/surfaces/visual/views/home/title')?.kind, 'dynamic');
  assert.equal(visual.get(`${body}/props/direction`)?.kind, 'dynamic');
  assert.equal(visual.get(`${body}/children/0/fallback/props/value`)?.value, '=state.saved');
  assert.equal(visual.get(`${body}/children/1/bind/value`)?.kind, 'path');
  assert.equal(visual.get(`${body}/children/2/on/press/with`)?.kind, 'dynamic');
  assert.equal(visual.get(`${body}/children/4/when`)?.kind, 'expression');
  assert.equal(visual.get(`${body}/children/4/slots/item/children/1/on/press/0/with`)?.kind, 'dynamic');
  assert.equal(visual.get(`${body}/children/5/each/in`)?.kind, 'expression');
  assert.equal(visual.get(`${body}/children/5/each/key`)?.value, 'big.id');
  const deposit = '/surfaces/visual/views/deposit/body/children/1/on/press/0';
  assert.equal(visual.get(`${deposit}/if`)?.kind, 'expression');
  assert.equal(visual.get(`${deposit}/then/0/with`)?.kind, 'dynamic');

  const parts = byPointer(locate('definition', fixture('definitions/valid/parts.oad.json')));
  assert.equal(parts.get('/parts/budget/with/goal')?.value, '=state.tripCost');
  assert.equal(parts.get('/parts/budget/grants/readSavings/where')?.kind, 'expression');
  assert.equal(parts.get('/exports/inputs/cost')?.kind, 'path');
  assert.equal(parts.has('/parts/budget/grants/sendReminders'), false);
  const packing = '/surfaces/visual/views/overview/body/children/2';
  assert.equal(parts.get(`${packing}/when`)?.kind, 'expression');
  assert.equal(parts.has(`${packing}/id`), false);
  assert.equal(visual.get(`${body}/children/6/each/in`)?.kind, 'expression');
  assert.equal(visual.has(`${body}/children/6/each/key`), false);
  assert.equal(visual.get(`${body}/children/4/props/items`)?.value, '=state.deposits');

  const typed = byPointer(locate('definition', fixture('definitions/valid/catalog-types.oad.json')));
  assert.equal(typed.get('/grants/loadLogos/where')?.kind, 'expression');
  assert.equal(typed.get('/capabilities/images/config')?.kind, 'dynamic');
  assert.equal(typed.has('/state/transactions/type'), false);
  assert.equal(typed.has('/types/Statement/properties/settlement/oneOf/0/$ref'), false);
});

test('locate finds the expressions, paths and dynamic values of requirements, confirmation and the newer steps', () => {
  const actions = byPointer(locate('definition', fixture('definitions/valid/actions-require-confirm.oad.json')));
  assert.equal(actions.get('/actions/setGoal/require/0/that')?.kind, 'expression');
  assert.equal(actions.get('/actions/setGoal/require/0/that')?.value, 'input.amount > 0');
  assert.equal(actions.get('/actions/setGoal/require/1/message')?.kind, 'dynamic');
  assert.equal(actions.get('/actions/startOver/confirm/message')?.kind, 'dynamic');
  assert.equal(actions.has('/actions/setGoal/confirm'), false);
  assert.equal(actions.has('/actions/clearGoal/confirm'), false);

  const steps = byPointer(locate('definition', fixture('definitions/valid/step-failure-handling.oad.json')));
  const report = '/actions/fileReport/steps';
  assert.equal(steps.get(`${report}/0/to`)?.value, '=uuid()');
  assert.equal(steps.get(`${report}/0/to`)?.kind, 'dynamic');
  assert.equal(steps.has(`${report}/0/let`), false);
  assert.equal(steps.get(`${report}/1/orElse`)?.kind, 'dynamic');
  assert.equal(steps.get(`${report}/3/each`)?.kind, 'expression');
  assert.equal(steps.has(`${report}/3/indexAs`), false);
  assert.equal(steps.get(`${report}/3/do/0/orElse`)?.value, '=position');
  assert.equal(steps.get(`${report}/4/once`)?.kind, 'dynamic');
  assert.equal(steps.get(`${report}/4/orElse`)?.value, null);
  assert.equal(steps.get(`${report}/5/refresh`)?.kind, 'path');
  assert.equal(steps.get(`${report}/5/refresh`)?.value, 'state.balance');

  const sources = byPointer(locate('definition', fixture('definitions/valid/sources.oad.json')));
  assert.equal(sources.get('/state/openTickets/source/when')?.kind, 'expression');
  assert.equal(sources.get('/state/openTickets/source/with')?.kind, 'dynamic');
  assert.equal(sources.has('/state/openTickets/source/pages'), false);

  const paths = byPointer(locate('definition', fixture('definitions/valid/selector-paths.oad.json')));
  assert.deepEqual(paths.get('/actions/recordResult/steps/0/set'), {
    pointer: '/actions/recordResult/steps/0/set',
    kind: 'path',
    value: 'state.inspections[id=input.inspectionId].checks[key=input.check].result',
  });
  assert.equal(paths.get('/actions/dropCheck/steps/0/remove')?.kind, 'path');
  assert.equal(paths.get('/actions/resetResults/steps/0/where')?.kind, 'expression');
});

test('locate walks view state, bindings with selectors, handler steps and the voice surface', () => {
  const view = byPointer(locate('definition', fixture('definitions/valid/view-state.oad.json')));
  const home = '/surfaces/visual/views/home';
  assert.equal(view.get(`${home}/state/draftTitle/initial`)?.kind, 'dynamic');
  assert.equal(view.has(`${home}/state/lastAnswer`), false);
  assert.equal(view.get(`${home}/body/children/0/bind/value`)?.value, 'view.draftTitle');
  assert.equal(view.get(`${home}/body/children/0/bind/value`)?.kind, 'path');
  const row = `${home}/body/children/1`;
  assert.equal(view.get(`${row}/each/in`)?.kind, 'expression');
  assert.equal(view.has(`${row}/each/indexAs`), false);
  assert.equal(view.get(`${row}/children/0/bind/value`)?.value, 'state.answers[id=answer.id].note');
  assert.equal(view.get(`${row}/children/1/on/press/0/set`)?.kind, 'path');
  assert.equal(view.get(`${row}/children/1/on/press/1/set`)?.value, 'view.lastAnswer');
  const submit = `${home}/body/children/2/on/press`;
  assert.equal(view.get(`${submit}/0/to`)?.value, '=view.draftTitle');
  assert.equal(view.get(`${submit}/3/refresh`)?.kind, 'path');
  assert.equal(view.get(`${submit}/4/with`)?.kind, 'dynamic');
  assert.equal(view.get(`${home}/body/children/3/fallback/props/value`)?.kind, 'dynamic');

  const voice = byPointer(locate('definition', fixture('definitions/valid/voice-replies.oad.json')));
  assert.equal(voice.get('/surfaces/voice/greeting')?.kind, 'dynamic');
  assert.equal(voice.get('/surfaces/voice/intents/howFar/reply')?.kind, 'dynamic');
  assert.equal(voice.get('/surfaces/voice/announce/goalReached')?.value, 'Goal reached. Well done.');
  assert.equal(voice.get('/surfaces/voice/announce/flow:plan')?.kind, 'dynamic');
  assert.equal(voice.has('/surfaces/voice/intents/howFar/examples/0'), false);
  assert.equal(voice.get('/actions/logDeposit/require/0/that')?.kind, 'expression');
});

test('locate reports nothing for documents without expressions', () => {
  assert.deepEqual(locate('catalog', fixture('catalogs/valid/mixed.oadcatalog.json')), []);
  assert.deepEqual(locate('definition', fixture('definitions/valid/minimal.oad.json')), []);
});
