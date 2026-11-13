import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STEP_KINDS,
  documentKind,
  isCapabilityContract,
  isCapabilityGrant,
  isCatalog,
  isCodeGrant,
  isControlContract,
  isControlNode,
  isDefinition,
  isDerivedState,
  isDesign,
  isEventTrigger,
  isExternalCodeModule,
  isInlineCodeModule,
  isNavigateStep,
  isPartNode,
  isRunStep,
  isSourcedState,
  isStoredState,
  stateKind,
  stepKind,
  triggerKind,
} from '../src/index.ts';

test('state kinds', () => {
  assert.equal(stateKind({ type: 'number', initial: 1 }), 'stored');
  assert.equal(stateKind({ type: 'number' }), 'stored');
  assert.equal(stateKind({ type: 'number', derive: '1' }), 'derived');
  assert.equal(stateKind({ type: 'number', source: { call: 'a.b' } }), 'sourced');
  assert.ok(isStoredState({ type: 'x' }) && isDerivedState({ derive: 'x' }) && isSourcedState({ source: {} }));
  assert.equal(isStoredState(null), false);
});

test('step kinds', () => {
  for (const kind of STEP_KINDS) assert.equal(stepKind({ [kind]: 'x' }), kind);
  assert.equal(stepKind({}), undefined);
  assert.equal(stepKind('set'), undefined);
  assert.equal(stepKind(Object.create({ set: 'inherited' })), undefined);
  assert.ok(isRunStep({ run: 'a' }) && isNavigateStep({ navigate: 'back' }));
});

test('triggers, nodes, grants, code modules and contracts', () => {
  assert.equal(triggerKind({ every: 'PT1M' }), 'every');
  assert.equal(triggerKind({ nope: 1 }), undefined);
  assert.ok(isEventTrigger({ event: 'x' }));
  assert.ok(isControlNode({ control: 'a:b' }) && !isPartNode({ control: 'a:b' }));
  assert.ok(isPartNode({ part: 'p', view: 'v' }));
  assert.ok(isCapabilityGrant({ capability: 'a' }) && isCodeGrant({ code: 'm' }) && !isCodeGrant({ capability: 'a' }));
  assert.ok(isInlineCodeModule({ source: '' }) && isExternalCodeModule({ module: {} }));
  assert.ok(isControlContract({ kind: 'control' }) && isCapabilityContract({ kind: 'capability' }));
});

test('document kinds', () => {
  assert.ok(isDefinition({ oad: '0.2' }) && isCatalog({ oadCatalog: '0.2' }) && isDesign({ oadDesign: '0.2' }));
  assert.equal(documentKind({ oadCatalog: '0.2' }), 'catalog');
  assert.equal(documentKind({ oadDesign: '0.2' }), 'design');
  assert.equal(documentKind({ oad: '0.2' }), 'definition');
  assert.equal(documentKind([]), undefined);
});
