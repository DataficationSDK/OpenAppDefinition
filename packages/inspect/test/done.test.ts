/**
 * An action's `done` message in words: the explanation says what the action
 * tells whoever started it once it has been done, a voice intent without a
 * reply of its own says the action's message, and a change of the message is
 * a change of the action's words, not of what the app may do.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Definition } from '@openappdefinition/core';
import { explain, explainChange, renderChange, renderExplanation } from '../src/index.ts';
import { linkDefinition, readDefinition, repo } from './load.ts';

type Def = Record<string, any>;

const tripSavings = join(repo, 'examples/trip-savings/trip-savings.oad.json');

async function explained(edit: (d: Def) => void): Promise<string> {
  const d = readDefinition(tripSavings) as unknown as Def;
  edit(d);
  return renderExplanation(explain(await linkDefinition(d as unknown as Definition)), 'text');
}

test('the explanation says what an action tells whoever started it, in the app\'s own words, verbatim or in words', async () => {
  const plain = await explained(() => {});
  assert.doesNotMatch(plain, /Once it has been done/);
  const fixed = await explained((d) => {
    d.actions.setGoal.done = { message: 'Goal saved.' };
  });
  assert.match(fixed, /Once it has been done, it tells whoever started it, a person or an agent, in the app’s own words: “Goal saved\.”/);
  const computed = await explained((d) => {
    d.actions.setGoal.done = { message: '=`Goal set to ${input.amount}.`' };
  });
  assert.match(computed, /in the app’s own words: “Goal set to \[the amount given\]\.”/);
});

test('a voice intent without a reply says the action\'s message', async () => {
  const text = await explained((d) => {
    d.actions.setGoal.done = { message: 'Goal saved.' };
    d.surfaces.voice = { intents: { goal: { action: 'setGoal', examples: ['set my goal to {amount}'] } } };
  });
  assert.match(text, /When the action succeeds, it says what the action says once it has been done\./);
});

async function change(edit: (after: Def, before: Def) => void): Promise<string> {
  const before = readDefinition(tripSavings) as unknown as Def;
  before.actions.setGoal.done = { message: 'Goal saved.' };
  const after = JSON.parse(JSON.stringify(before)) as Def;
  edit(after, before);
  const result = explainChange(await linkDefinition(before as unknown as Definition), await linkDefinition(after as unknown as Definition));
  assert.equal(result.permissions.length, 0, 'words for whoever started it never change what the app may do');
  return renderChange(result);
}

test('a message added, changed or removed is a change of the action, in words', async () => {
  assert.match(await change((a) => (a.actions.addCashDeposit.done = { message: 'Added.' })), /The action add cash deposit changed\.[\s\S]*It now says something once it has been done\. Once it has been done, it tells whoever started it, a person or an agent, in the app’s own words: “Added\.”/i);
  assert.match(await change((a) => (a.actions.setGoal.done = { message: 'Saved your goal.' })), /What it says once it has been done changed\. Once it has been done[^\n]*“Saved your goal\.”/);
  assert.match(await change((a) => delete a.actions.setGoal.done), /It no longer says anything once it has been done\./);
});
