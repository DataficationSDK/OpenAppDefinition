/**
 * What an app's expressions cost, as the tools tell it: a look names each
 * expression that used more than 80 percent of the cost budget of one
 * expression, or ran out of it, with where it is and what to do; for an app
 * with a rule on a timer of under a second it runs a bounded number of
 * frames after its last screen and says how many had a part that could not
 * be drawn; create_app, change_app and look_at_app carry both. An app whose
 * expressions are all cheap is told none of it. Also the claims the guide
 * makes of a scene within its budget.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BUDGET, evaluate } from '@openappdefinition/expr';
import { look, lookText } from '../src/look.ts';
import { FRAMES_MS, MAX_FRAMES } from '../src/look-run.ts';
import { readGuide } from '../src/guide.ts';
import { NOW, writeApp } from './look-fixtures.ts';
import { connected } from './server-helpers.ts';
import { BOARD_COLUMNS, SCENE_POINTER, boardApp, cheapAnimation, flashingApp } from './cost-fixtures.ts';

const NEAR = /the scene of "Game screen" \(\/surfaces\/visual\/views\/home\/body\/children\/1\/props\/scene\) used ([\d,]+) of the 100,000 cost units one expression may use \((\d+) percent\); a frame that needs more is not drawn/;
const OVER = /the scene of "Game screen" \(\/surfaces\/visual\/views\/home\/body\/children\/1\/props\/scene\) needed more than the 100,000 cost units one expression may use in (\d+) of the (\d+) evaluations the look made, which failed, and used up to ([\d,]+) in the others/;

test('a look names a scene over its budget on every other frame, and says how many frames after the first could not be drawn', async (t) => {
  const r = await look({ definition: writeApp(t, flashingApp()) }, { now: NOW });
  assert.equal(r.ok, true, r.failure);
  assert.equal(r.costs?.length, 1, JSON.stringify(r.costs));
  const over = OVER.exec(r.costs![0]!);
  assert.ok(over !== null, r.costs![0]);
  assert.ok(Number(over[3]!.replace(/,/g, '')) > 0.8 * DEFAULT_BUDGET, over[3]);
  assert.match(r.costs![0]!, /a frame that needs more is not drawn, so an animation stutters, and a canvas whose scene cannot be drawn at all shows a placeholder\. Move what is the same on every frame into a derived state entry, which is evaluated only when what it reads changes and has a budget of its own, or split the scene into several expressions/);
  const f = r.frames!;
  assert.equal(f.rule, 'tick');
  assert.equal(f.every, 'PT0.2S');
  assert.ok(f.ran >= 2 && f.ran <= MAX_FRAMES, JSON.stringify(f));
  // Odd frames are over the budget, even ones are not.
  assert.ok(f.failed >= 1 && f.failed < f.ran, JSON.stringify(f));
  assert.match(f.first!, /^view\.expression at \/surfaces\/visual\/views\/home\/body\/children\/1: the prop "scene" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out$/);
  t.diagnostic(`frames: ${f.ran} in ${f.ms} ms`);
  assert.ok(f.ms <= FRAMES_MS + 150, `the frames took ${f.ms} ms`);
  const text = lookText(r);
  assert.match(text, /^costs:\n {2}the scene of "Game screen"/m);
  assert.match(text, new RegExp(`^frames: after the last screen the look let the rule tick fall due ${f.ran} times \\(every PT0\\.2S, \\d+ ms\\), and ${f.failed} of the ${f.ran} frames had a part that could not be drawn; the first: view\\.expression at `, 'm'));
  // The screens printed are those before the frames: the first screen shows frame 0, which is drawn.
  assert.match(r.screens[0]!.text, /"Frame 0"/);
  assert.deepEqual(r.screens[0]!.problems, []);
});

test('a look names a scene at about 90 percent of its budget, and says nothing of frames when no rule runs under a second', async (t) => {
  const r = await look({ definition: writeApp(t, flashingApp('PT2S')) }, { now: NOW });
  assert.equal(r.ok, true, r.failure);
  assert.equal(r.costs?.length, 1, JSON.stringify(r.costs));
  const near = NEAR.exec(r.costs![0]!);
  assert.ok(near !== null, r.costs![0]);
  const used = Number(near[1]!.replace(/,/g, ''));
  assert.ok(used > 0.8 * DEFAULT_BUDGET && used <= DEFAULT_BUDGET, String(used));
  assert.equal(Number(near[2]), Math.floor((used / DEFAULT_BUDGET) * 100));
  assert.equal(r.frames, undefined);
  assert.doesNotMatch(lookText(r), /^frames:/m);
});

test('a look names a derived entry near its budget by its name', async (t) => {
  const app = flashingApp('PT2S');
  (app['state'] as Record<string, unknown>)['big'] = { type: 'boolean', derive: 'size(range(42000)) > 0', description: 'Costly for nothing.' };
  const r = await look({ definition: writeApp(t, app) }, { now: NOW });
  const line = (r.costs ?? []).find((c) => c.startsWith('the derive of state.big'));
  assert.ok(line !== undefined, JSON.stringify(r.costs));
  assert.match(line, /^the derive of state\.big \(\/state\/big\/derive\) used 84,00\d of the 100,000 cost units one expression may use \(84 percent\); when it needs more, the entry is null\./);
});

test('an animation whose expressions are all cheap gets no line about costs or frames', async (t) => {
  const r = await look({ definition: writeApp(t, cheapAnimation()) }, { now: NOW });
  assert.equal(r.ok, true, r.failure);
  assert.equal(r.costs, undefined);
  assert.ok(r.frames !== undefined && r.frames.ran >= 2 && r.frames.failed === 0, JSON.stringify(r.frames));
  const text = lookText(r);
  assert.doesNotMatch(text, /^costs:/m);
  assert.doesNotMatch(text, /^frames:/m);
});

test('create_app, change_app and look_at_app carry the cost of the scene and the frames that could not be drawn; a cheap app carries neither', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'flash', definition: flashingApp(), intent: 'a canvas that moves' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  assert.match(made.text, /\nExpressions near or past the cost budget of one expression while the look ran the app \(fix them with change_app\):\n- the scene of "Game screen" \(\/surfaces/);
  assert.match(made.text, OVER);
  assert.match(made.text, /\nFrames of the animation \(fix them with change_app\): after the last screen the look let the rule tick fall due \d+ times \(every PT0\.2S, \d+ ms\), and \d+ of the \d+ frames had a part that could not be drawn; the first: view\.expression at \/surfaces\/visual\/views\/home\/body\/children\/1: the prop "scene" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out/);

  const looked = await c.call('look_at_app', { name: 'flash' });
  assert.match(looked.text, OVER);
  assert.match(looked.text, /^frames: after the last screen/m);

  // Slower, the scene is near its budget on the frame the look shows, and no rule runs fast enough for frames.
  const slower = await c.call('change_app', { name: 'flash', patch: [{ op: 'replace', path: '/rules/tick/when/every', value: 'PT2S' }], intent: 'move slower' });
  assert.equal(slower.isError, false, slower.text.slice(0, 400));
  assert.match(slower.text, NEAR);
  assert.doesNotMatch(slower.text, /Frames of the animation/);

  const cheap = await c.call('create_app', { name: 'steady', definition: cheapAnimation(), intent: 'a cheap canvas that moves' });
  assert.equal(cheap.isError, false, cheap.text.slice(0, 400));
  assert.doesNotMatch(cheap.text, /cost budget|Frames of the animation/);
  const fine = await c.call('look_at_app', { name: 'steady' });
  assert.doesNotMatch(fine.text, /^(costs|frames):/m);
});

/** The cost of one evaluation of `source`. */
function costOf(source: string): number {
  let cost = 0;
  try {
    evaluate(source, {}, { onCost: (c) => (cost = c) });
  } catch {
    // An evaluation that ran out still tells its cost.
  }
  return cost;
}

test('the guide on a scene within its budget: 3,000 cells drawn on every frame from two derived entries or two groups, never from one expression', async (t) => {
  const rules = readGuide('rules');
  assert.match(rules, /\*\*A scene within its budget\.\*\*/);
  assert.match(rules, /a frame whose scene needs more is not drawn, so an animation stutters, and a canvas whose scene cannot be drawn at all shows a placeholder\./);
  assert.match(rules, /20 to 40 units for a cell placed and colored from its index/);
  assert.match(rules, /A board of 3,000 cells is over the budget as one expression, and drawn on every frame as two derived entries or two groups of 1,500/);

  // What a cell costs, in round numbers.
  const half = (boardApp('derived')['state'] as Record<string, { derive?: string }>)['top']!.derive!;
  const halfCost = costOf(half);
  const perCell = halfCost / (25 * BOARD_COLUMNS);
  t.diagnostic(`1,500 cells cost ${halfCost} units, ${perCell.toFixed(1)} each`);
  assert.ok(perCell >= 20 && perCell <= 40, String(perCell));
  assert.ok(2 * halfCost > DEFAULT_BUDGET && halfCost < 0.8 * DEFAULT_BUDGET);
  // A plainer cell, placed from its index in two colors, is at the low end.
  const plain = costOf("range(1000).map(i, {kind: 'rect', x: i % 50 / 50.0, y: i / 50 / 20.0, width: 0.018, height: 0.04, fill: i % 2 == 0 ? 'text' : 'accent'})") / 1000;
  t.diagnostic(`a plainer cell costs ${plain.toFixed(1)} units`);
  assert.ok(plain >= 20 && plain <= 40, String(plain));

  const one = await look({ definition: writeApp(t, boardApp('one')) }, { now: NOW });
  assert.equal(one.ok, true, one.failure);
  assert.match(one.costs?.[0] ?? '', new RegExp(`^the scene of "Game screen" \\(${SCENE_POINTER.replace(/\//g, '\\/')}\\) needed more than the 100,000 cost units one expression may use in (\\d+) of the \\1 evaluations`));
  assert.ok(one.frames !== undefined && one.frames.ran >= 2 && one.frames.failed === one.frames.ran, JSON.stringify(one.frames));
  assert.match(one.screens[0]!.text, /placeholder for canvas/);

  for (const how of ['groups', 'derived'] as const) {
    const r = await look({ definition: writeApp(t, boardApp(how)) }, { now: NOW });
    assert.equal(r.ok, true, r.failure);
    assert.equal(r.costs, undefined, `${how}: ${JSON.stringify(r.costs)}`);
    assert.ok(r.frames !== undefined && r.frames.ran >= 3 && r.frames.failed === 0, `${how}: ${JSON.stringify(r.frames)}`);
    const shapes = how === 'groups' ? /application \(canvas\) "Game screen" 3 shape\(s\), 2 group\(s\) holding 3000 shape\(s\)/ : /application \(canvas\) "Game screen" 3001 shape\(s\)/;
    assert.match(r.screens[0]!.text, shapes, how);
  }
});
