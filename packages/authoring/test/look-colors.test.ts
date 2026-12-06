/**
 * A look names a color a control gives that the design does not have: a
 * canvas shape filled with `none`, `transparent`, `red` or a name read from
 * the app's state is painted in another color of the design, and the look's
 * problem line says which name, what is painted instead and what to write.
 * A color of the design gives no line, and a line is given once in a look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import type { LookAct, LookResult } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';
import { connected } from './server-helpers.ts';

type Shape = Record<string, unknown>;

/** An app of one canvas "Ring" drawing `scene`, with state.c holding `color` and a button that leaves it as it is. */
function ring(scene: Shape[] | string, options: { color?: string; motion?: string } = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.ring',
    version: '1.0.0',
    meta: { name: 'Ring', description: 'A ring drawn on a canvas.' },
    uses: { catalogs: { core: CORE } },
    state: {
      c: { type: 'string', initial: options.color ?? 'accent', description: 'The color of the ring.' },
      n: { type: 'number', initial: 0, description: 'How many times Again was pressed.' },
    },
    actions: {
      again: { description: 'Count a press.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
      blue: { description: 'Paint the ring blue.', steps: [{ set: 'state.c', to: 'blue' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Ring',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:canvas', props: { label: 'Ring', aspect: 1, scene, ...(options.motion === undefined ? {} : { motion: options.motion }) } },
                { control: 'core:button', props: { label: 'Again' }, on: { press: { run: 'again' } } },
                { control: 'core:button', props: { label: 'Blue' }, on: { press: { run: 'blue' } } },
              ],
            },
          },
        },
      },
    },
  };
}

const circle = (extra: Shape): Shape => ({ kind: 'circle', x: 0.5, y: 0.5, r: 0.3, ...extra });

async function lookAt(t: { after(fn: () => void): void }, definition: Record<string, unknown>, acts?: LookAct[]): Promise<LookResult> {
  const r = await look({ definition: writeApp(t, definition), sample: false }, { now: NOW, ...(acts === undefined ? {} : { acts }) });
  assert.equal(r.ok, true, r.failure ?? JSON.stringify(r.diagnostics));
  return r;
}

/** The lines about colors, screen by screen. */
const colorLines = (r: LookResult): string[][] => r.screens.map((s) => s.problems.filter((p) => / not (?:a color|colors|a motion) of the design/.test(p)));

const COLORS = 'surface, surfaceRaised, surfaceSunken, text, textMuted, border, outline, accent, onAccent, focus, neutral, info, success, warning, danger, category1, category2, category3, category4, category5, category6, category7, category8';
const NONE = 'the canvas "Ring": "none" is not a color of the design, so accent is painted in its place; to paint no fill or no stroke, leave the prop out (a gradient stop fades out with "opacity": 0).';
const RED = `the canvas "Ring": "red" is not a color of the design, so accent is painted in its place; the colors of the design are ${COLORS}.`;

test('a fill of none: the line says accent is painted and a fill left out paints nothing', async (t) => {
  const r = await lookAt(t, ring([circle({ fill: 'none', stroke: 'text' })]));
  assert.deepEqual(colorLines(r), [[NONE]]);
});

test('a fill of transparent: the same line with its name', async (t) => {
  const r = await lookAt(t, ring([circle({ fill: 'transparent' })]));
  assert.deepEqual(colorLines(r), [[NONE.replace('"none"', '"transparent"')]]);
});

test('a fill of red, or a hex value: the line lists the colors of the design', async (t) => {
  const r = await lookAt(t, ring([circle({ fill: 'red' })]));
  assert.deepEqual(colorLines(r), [[RED]]);
  const hex = await lookAt(t, ring([circle({ fill: '#ff0000' })]));
  assert.deepEqual(colorLines(hex), [[RED.replace('"red"', '"#ff0000"')]]);
});

test('a stroke of red is painted in text: the line says so, beside the fill of none on the same canvas', async (t) => {
  const r = await lookAt(t, ring([circle({ fill: 'none', stroke: 'red' })]));
  assert.deepEqual(colorLines(r), [
    [`the canvas "Ring": "none" and "red" are not colors of the design, so accent or text is painted in their place; to paint no fill or no stroke, leave the prop out (a gradient stop fades out with "opacity": 0); the colors of the design are ${COLORS}.`],
  ]);
});

test('a name read from state is cleaned of control characters and cut', async (t) => {
  const r = await lookAt(t, ring('=[{kind: \'circle\', x: 0.5, y: 0.5, r: 0.3, fill: state.c}]', { color: `red\u001b[31m\u0007${'x'.repeat(200)}` }));
  const lines = colorLines(r);
  assert.equal(lines.flat().length, 1, JSON.stringify(lines));
  const line = lines[0]![0]!;
  assert.match(line, /^the canvas "Ring": "red[^"]{1,40}" is not a color of the design, so accent is painted in its place; the colors of the design are /);
  assert.doesNotMatch(line, /[\u0000-\u001f\u007f]/u);
  assert.ok(line.length <= 500);
});

test('a color of the design gives no line, and nor does a fill left out', async (t) => {
  const r = await lookAt(t, ring([circle({ fill: 'category2', stroke: 'text' }), circle({ stroke: 'accent', r: 0.1 })]));
  assert.deepEqual(colorLines(r), [[]]);
  assert.ok(!r.screens[0]!.problems.some((p) => p.includes('not a color')), r.screens[0]!.problems.join('\n'));
});

test('a motion the design lacks gets a line of its own with the motions of the design', async (t) => {
  const r = await lookAt(t, ring([circle({ fill: 'accent' })], { motion: 'snappy' }));
  assert.deepEqual(colorLines(r), [['the canvas "Ring": "snappy" is not a motion of the design, so standard is used in its place; the motions of the design are quick, standard, slow.']]);
});

test('the line is given once in a look of several screens, and again for a new name', async (t) => {
  const r = await lookAt(t, ring([circle({ fill: 'none' })]), [{ press: 'Again' }, { press: 'Again' }, { press: 'Again' }]);
  const lines = colorLines(r);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.flat(), [NONE]);
  const read = await lookAt(t, ring('=[{kind: \'circle\', x: 0.5, y: 0.5, r: 0.3, fill: state.c}]', { color: 'red' }), [{ press: 'Again' }, { press: 'Blue' }, { press: 'Again' }]);
  assert.deepEqual(colorLines(read), [[RED], [], [RED.replace('"red"', '"blue"')], []]);
});

test('create_app, change_app and look_at_app each carry the line', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'ring', definition: ring([circle({ fill: 'none' })]), intent: 'a ring' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  assert.ok(made.text.includes(`Problems the look found (fix them with change_app):\n- ${NONE}`), made.text);
  const changed = await c.call('change_app', { name: 'ring', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/0/props/scene/0/fill', value: 'red' }], intent: 'paint the ring red' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.ok(changed.text.includes(`\n- ${RED}`), changed.text);
  const looked = await c.call('look_at_app', { name: 'ring', acts: [{ press: 'Again' }] });
  assert.equal(looked.isError, false, looked.text.slice(0, 400));
  assert.equal(looked.text.split('"red" is not a color of the design').length - 1, 1, 'given once in the look');
  assert.ok(looked.text.includes(`problem: ${RED}`), looked.text);
});
