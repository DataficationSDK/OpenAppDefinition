/**
 * A look says which texts of a canvas reach past its edge, from the same
 * estimated box as for texts under later shapes: a text counts when at least
 * a tenth of its box and not all of it lies outside the canvas. Scenes of
 * titles and labels near the edges, in groups and on a canvas that is not
 * square.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import type { LookAct, LookResult } from '../src/look.ts';
import { EDGE_SHARE, MAX_COVER_PAIRS, MAX_EDGE_TEXTS, edgeLine, edgeTexts, textWidth } from '../src/look-canvas.ts';
import type { CanvasShape } from '@openappdefinition/web';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

type Shape = Record<string, unknown>;

/** An app of one canvas "Sales" drawing `scene`, a literal list or an expression, with a button that moves state.x. */
function chart(scene: Shape[] | string, aspect = 1): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.sales',
    version: '1.0.0',
    meta: { name: 'Sales', description: 'Sales drawn on a canvas.' },
    uses: { catalogs: { core: CORE } },
    state: { x: { type: 'number', initial: 0.5, description: 'Where the moving label is.' } },
    actions: { next: { description: 'Move the label on.', steps: [{ set: 'state.x', to: '=state.x + 0.1' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Sales',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:canvas', props: { label: 'Sales', aspect, scene } },
                { control: 'core:button', props: { label: 'Next' }, on: { press: { run: 'next' } } },
              ],
            },
          },
        },
      },
    },
  };
}

const text = (t: string, x: number, y: number, extra: Shape = {}): Shape => ({ kind: 'text', text: t, x, y, size: 0.06, ...extra });

async function lookAt(t: { after(fn: () => void): void }, definition: Record<string, unknown>, acts?: LookAct[]): Promise<LookResult> {
  const r = await look({ definition: writeApp(t, definition), sample: false }, { now: NOW, ...(acts === undefined ? {} : { acts }) });
  assert.equal(r.ok, true, r.failure ?? JSON.stringify(r.diagnostics));
  return r;
}

/** The lines about texts past the edge, screen by screen. */
const edgeLines = (r: LookResult): string[][] => r.screens.map((s) => s.problems.filter((p) => p.includes(' past its edge')));

const TAIL = 'move them in, shorten them, or draw them from their start or to their end (align). Text sizes are estimated.';

test('a centred title near the left edge and a word near the right edge: one line with both, which edge and how much', async (t) => {
  // "Quarterly revenue" is about 0.45 of the width wide at size 0.06: centred at 0.05 it reaches 0.17 past the left edge, about two fifths of its box;
  // "December", 0.26 wide, centred at 0.9 reaches 0.03 past the right edge, about a ninth of its box.
  const scene = [text('Quarterly revenue', 0.05, 0.08), text('December', 0.9, 0.92), text('Total', 0.5, 0.5), text('Q1', 0.2, 0.6)];
  const r = await lookAt(t, chart(scene));
  assert.deepEqual(edgeLines(r), [[`the canvas "Sales": 2 of its 4 texts reach past its edge, so they may be cut: "Quarterly revenue" at 0.05,0.08 is about half past the left edge, "December" at 0.9,0.92 about a tenth past the right edge; ${TAIL}`]]);
});

test('a text aligned to end at the right edge, or from its start at the left, fits: no line', async (t) => {
  const r = await lookAt(t, chart([text('Quarterly revenue', 0.02, 0.08, { align: 'start' }), text('December', 0.98, 0.92, { align: 'end' })]));
  assert.deepEqual(edgeLines(r), [[]]);
});

test('a text wholly outside the canvas is taken as meant: no line', async (t) => {
  const r = await lookAt(t, chart([text('Coming in', -0.5, 0.5), text('Below', 0.5, 1.5)]));
  assert.deepEqual(edgeLines(r), [[]]);
});

test('a text past the edge by less than a tenth of its box: no line; by a tenth: a line', () => {
  // A text drawn from its start, its box 1 wide in units of the font size: the share past the right edge is set exactly.
  const at = (share: number): Shape[] => [{ kind: 'text', text: 'Ma', x: 1 - (1 - share) * textWidth('Ma') * 0.1, y: 0.5, size: 0.1, align: 'start' }];
  assert.equal(EDGE_SHARE, 0.1);
  assert.equal(edgeTexts(shapes(at(0.09)), 1), undefined);
  assert.equal(edgeTexts(shapes(at(0.11)), 1)?.found[0]?.edge, 'right');
});

test('a text in a group that is moved and scaled is placed as the painter places it', async (t) => {
  // The group's own units are a tenth of the width from (0.8, 0.1): the label at (1.5, 2) of the group is at 0.95,0.3 on the canvas,
  // 0.23 of the width wide, and reaches 0.065 past the right edge, between a quarter and a third of its box.
  const r = await lookAt(t, chart([{ kind: 'group', x: 0.8, y: 0.1, scale: 0.1, shapes: [text('Revenue', 1.5, 2, { size: 0.6 })] }]));
  assert.deepEqual(edgeLines(r), [[`the canvas "Sales": 1 of its 1 texts reaches past its edge, so it may be cut: "Revenue" at 0.95,0.3 is about a quarter past the right edge; move it in, shorten it, or draw it from its start or to its end (align). Text sizes are estimated.`]]);
});

test('a text in a turned group, or turned itself, is not checked', async (t) => {
  const r = await lookAt(t, chart([{ kind: 'group', x: 0, y: 0.5, rotation: 90, shapes: [text('Revenue', 0, 0)] }, text('Months', 0.98, 0.5, { rotation: 90 })]));
  assert.deepEqual(edgeLines(r), [[]]);
});

test('on a canvas twice as wide as it is high a label near the bottom reaches past the bottom edge', async (t) => {
  // At y 0.98 of the height (0.49 of the width) the box of a text of size 0.06 reaches 0.0092 of the width under the bottom, a fifth of its height.
  const r = await lookAt(t, chart([text('Months', 0.5, 0.98), text('Up', 0.5, 0.92)], 2));
  assert.deepEqual(edgeLines(r), [[`the canvas "Sales": 1 of its 2 texts reaches past its edge, so it may be cut: "Months" at 0.5,0.98 is about a quarter past the bottom edge; move it in, shorten it, or draw it from its start or to its end (align). Text sizes are estimated.`]]);
});

test('the line is given once for a canvas in a look, while a label moves on past the edge', async (t) => {
  const r = await lookAt(t, chart('=[{kind: \'text\', text: \'Moving label\', x: state.x + 0.3, y: 0.5, size: 0.06}]'), [{ press: 'Next' }, { press: 'Next' }, { press: 'Next' }]);
  // "Moving label" is 0.33 of the width wide: at 0.8 it fits, and at 0.9, 1 and 1.1 it reaches past the right edge.
  const lines = edgeLines(r);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.map((l) => l.length), [0, 1, 0, 0]);
  assert.match(lines[1]![0]!, /^the canvas "Sales": 1 of its 1 texts reaches past its edge, so it may be cut: "Moving label" at 0\.9,0\.5 is about a quarter past the right edge;/);
});

test('beside the line about texts under later shapes, each within the length of a problem line', async (t) => {
  const scene = [text('7', 0.3, 0.3), { kind: 'circle', x: 0.3, y: 0.32, r: 0.03, fill: 'accent' }, text('Quarterly revenue', 0.05, 0.08)];
  const r = await lookAt(t, chart(scene));
  const all = r.screens[0]!.problems.filter((p) => p.startsWith('the canvas'));
  assert.equal(all.length, 2, all.join('\n'));
  assert.match(all[0]!, /texts is drawn before a shape that reaches over it/);
  assert.match(all[1]!, /past its edge/);
  // A line naming the most texts with long texts and a long label keeps to the length of a problem line.
  const many = Array.from({ length: 40 }, (_, i) => text(`${'A very long label that runs on '.repeat(3)}${i}`, 0.05, 0.02 * i + 0.1));
  const report = edgeTexts(shapes(many), 1)!;
  assert.equal(report.found.length, 40);
  const line = edgeLine('L'.repeat(300), report);
  assert.ok(line.length <= 500, String(line.length));
  assert.match(line, /, and 3[789] more; move them in/);
});

test('a canvas beyond the bound of covers is still checked at its edges; one with more texts than its own bound is not', async (t) => {
  // 1000 texts under 501 panels drawn after them: past the bound of covers, so no line about covers; the first text reaches past the edge.
  const texts = Array.from({ length: 1000 }, (_, i) => text(String(i % 10), i === 0 ? 0 : 0.5, 0.5, { size: 0.01 }));
  const panels = Array.from({ length: 501 }, () => ({ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'surface' }));
  assert.ok(1000 * 501 > MAX_COVER_PAIRS);
  const r = await lookAt(t, chart([...texts, ...panels]));
  const lines = r.screens[0]!.problems.filter((p) => p.startsWith('the canvas'));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0]!, /^the canvas "Sales": 1 of its 1000 texts reaches past its edge, so it may be cut: "0" at 0,0\.5 is about half past the left edge;/);
  const past = (n: number): CanvasShape[] => shapes(Array.from({ length: n }, (_, i) => text('W', i === 0 ? 0 : 0.5, 0.5, { size: 0.01 })));
  assert.equal(edgeTexts(past(MAX_EDGE_TEXTS), 1)?.found.length, 1);
  assert.equal(edgeTexts(past(MAX_EDGE_TEXTS + 1), 1), undefined);
});

/** Shapes as the painter takes them, with the defaults a scene's shapes are given. */
function shapes(list: Shape[]): CanvasShape[] {
  return list.map((s) => ({ rotation: 0, align: 'center', weight: 'regular', opacity: 1, ...s }) as unknown as CanvasShape);
}
