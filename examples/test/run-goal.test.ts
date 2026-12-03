/**
 * Goal on its own, driven end to end through the reference host: it opens as
 * one card asking for nothing, with its own count at zero and a goal of 8;
 * the person steps the count up and down and sets the goal on the card; the
 * card says how many are to go, and that the goal is reached once the count
 * gets there; the count never goes below zero, and a goal below 1 is
 * refused; and the count and the goal are kept when the app is opened again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check } from '@openappdefinition/core';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { exampleDefinition, start } from './drive.ts';
import type { Page } from './drive.ts';

const PATH = exampleDefinition('goal');

const BAR = { control: 'progress' };
const GOAL = { control: 'numberInput', text: 'Goal' };

function button(label: string): { control: string; where: (n: { props: Record<string, unknown> }) => boolean } {
  return { control: 'button', where: (n) => n.props['label'] === label };
}

/** The bar as a person reads it: its label, and how far along it is in whole percent. */
function bar(page: Page): [unknown, number] {
  const p = page.get(BAR).props;
  assert.equal(p['max'], 1);
  return [p['label'], Math.round(Number(p['value']) * 100)];
}

async function step(page: Page, label: 'One more' | 'One less', times = 1): Promise<void> {
  for (let i = 0; i < times; i++) assert.deepEqual(await page.press(button(label)), { ok: true });
}

async function setGoal(page: Page, goal: number): Promise<void> {
  assert.deepEqual(await page.event(GOAL, 'change', { value: goal }), { ok: true });
  await page.waitFor((p) => p.get(GOAL).props['value'] === goal, `the goal ${goal} to be shown`);
}

test('the definition checks with no error and no warning, and needs only the core catalog', async () => {
  const definition = JSON.parse(readFileSync(PATH, 'utf8')) as { uses: { catalogs: Record<string, { id: string }> }; capabilities?: unknown };
  assert.deepEqual(Object.values(definition.uses.catalogs).map((c) => c.id), ['org.openappdefinition.core']);
  assert.equal(definition.capabilities, undefined, 'it calls no capability');
  const registry = await loadRegistryFromDirectory(new URL('../../catalogs', import.meta.url).pathname);
  const { ok, diagnostics } = check(definition, registry);
  assert.equal(ok, true);
  assert.deepEqual(diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`), []);
});

test('it opens as one card, asking for nothing: its own count at zero toward a goal of 8, with the steppers', async (t) => {
  const app = await start(t, { example: 'goal' });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.deepEqual(page.sections(), [], 'one card, no sections');
  assert.ok(page.shows('Books this year'));
  assert.deepEqual(bar(page), ['0 of 8 books', 0]);
  assert.ok(page.shows('8 to go'));
  assert.ok(page.find(button('One more')) !== undefined && page.find(button('One less')) !== undefined, 'the count is the card’s own, so it can be stepped');
  assert.equal(page.get(GOAL).props['value'], 8);
});

test('stepping: one more and one less move the bar and the words, and the count stops at zero', async (t) => {
  const app = await start(t, { example: 'goal' });
  const page = app.page;
  await step(page, 'One more', 3);
  assert.deepEqual(bar(page), ['3 of 8 books', 38]);
  assert.ok(page.shows('5 to go'));
  await step(page, 'One less');
  assert.deepEqual(bar(page), ['2 of 8 books', 25]);
  await step(page, 'One less', 2);
  const below = await page.press(button('One less'));
  assert.equal(below.ok, false, 'the count cannot go below zero');
  assert.deepEqual(bar(page), ['0 of 8 books', 0]);
});

test('setting the goal: reached and not reached follow it, and a goal below 1 is refused', async (t) => {
  const app = await start(t, { example: 'goal' });
  const page = app.page;
  await step(page, 'One more', 3);
  assert.ok(!page.shows('Goal reached.'));

  await setGoal(page, 3);
  assert.deepEqual(bar(page), ['3 of 3 books', 100]);
  assert.ok(page.shows('Goal reached.'), 'the count has reached the goal');
  assert.ok(!page.shows(/to go$/));

  await step(page, 'One more');
  assert.deepEqual(bar(page), ['4 of 3 books', 100], 'counting goes on past the goal');
  assert.ok(page.shows('Goal reached.'));

  await setGoal(page, 10);
  assert.ok(!page.shows('Goal reached.'), 'a higher goal is not reached yet');
  assert.ok(page.shows('6 to go'));

  const zero = await page.event(GOAL, 'change', { value: 0 });
  assert.equal(zero.ok, false, 'a goal of zero is refused');
  const cleared = await page.event(GOAL, 'change', { value: null });
  assert.deepEqual(cleared, { ok: true }, 'a cleared field changes nothing');
  assert.deepEqual(bar(page), ['4 of 10 books', 40], 'the goal stays as it was');
});

test('the count and the goal are kept when the app is opened again', async (t) => {
  const app = await start(t, { example: 'goal' });
  await step(app.page, 'One more', 2);
  await setGoal(app.page, 5);
  const later = await app.restart();
  assert.deepEqual(bar(later.page), ['2 of 5 books', 40]);
  assert.ok(later.page.shows('3 to go'));
});
