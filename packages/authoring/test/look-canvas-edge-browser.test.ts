/**
 * What a person sees of a text of a canvas that reaches past its edge, in a
 * real browser drawing the app as the web host draws it: the text is cut at
 * the edge of the canvas, and nothing of it is drawn on what lies beside the
 * canvas. The look's line about such texts says they may be cut; this is
 * what it rests on. Runs only when OAD_CHROME holds the path of a Chrome
 * binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from '../../web/test/move-harness.ts';

type Json = Record<string, unknown>;

/** An app whose view is a stack: a canvas twice as wide as it is high drawing `scene`, and a line of text under it. */
function definition(scene: Json[]): Json {
  return {
    oad: '0.2',
    id: 'com.example.canvas-edge',
    version: '1.0.0',
    meta: { name: 'Canvas edge', description: 'A text near the edge of a canvas.', icon: 'edit' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Canvas edge',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:canvas', props: { label: 'Sales', aspect: 2, scene } },
                { control: 'core:text', props: { value: 'Under the canvas' } },
              ],
            },
          },
        },
      },
    },
  };
}

const PANEL: Json = { kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'surfaceSunken' };
/** A centred title near the left edge and a large word near the bottom right corner, both reaching well past the edge. */
const PAST: Json[] = [
  PANEL,
  { kind: 'text', text: 'Quarterly revenue', x: 0.05, y: 0.3, size: 0.08, fill: 'text' },
  { kind: 'text', text: 'December', x: 0.97, y: 0.97, size: 0.08, fill: 'text' },
];

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/drawn-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

const BOARD = `window.__q('canvas.oad-c-canvas-board')`;

/** The canvas's place on the page, in CSS pixels, and its bitmap's size. */
async function board(): Promise<{ left: number; top: number; right: number; bottom: number; w: number; h: number }> {
  return page.eval(`(() => { const c = ${BOARD}; const r = c.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: c.width, h: c.height }; })()`);
}

/** How many pixels of the canvas's bitmap in the columns `from` to `to` differ from the panel's color. */
async function inked(from: number, to: number): Promise<number> {
  return page.eval<number>(
    `(() => { const c = ${BOARD}; const d = c.getContext('2d').getImageData(${from}, 0, ${to - from}, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) n++; return n; })()`,
  );
}

test('a text reaching past the edge of a canvas is cut at the edge, and nothing of it is drawn beside the canvas', { skip: SKIP }, async () => {
  await page.size(720, 900);
  await page.open({ definition: definition([PANEL]), mode: 'light', ready: 'canvas.oad-c-canvas-board' });
  await page.settle(150);
  const at = await board();
  assert.ok(at.left >= 8 && at.top >= 8, `the canvas has room beside it on the page: ${JSON.stringify(at)}`);
  // What lies beside the canvas: the strip to its left and the band under it, down to the text under it.
  const left = { x: 0, y: Math.round(at.top), width: Math.floor(at.left) - 1, height: Math.round(at.bottom - at.top) };
  const below = { x: 0, y: Math.ceil(at.bottom) + 1, width: 720, height: 6 };
  const plainLeft = await page.screenshot(left);
  const plainBelow = await page.screenshot(below);
  assert.equal(await inked(0, 3), 0, 'the panel alone draws nothing at the left edge');

  await page.open({ definition: definition(PAST), mode: 'light', ready: 'canvas.oad-c-canvas-board' });
  await page.settle(150);
  assert.deepEqual(await board(), at, 'the canvas keeps its place');
  // The title's letters are drawn up to the edge: the first columns of the bitmap carry ink.
  assert.ok((await inked(0, 3)) > 0, 'the title is drawn up to the left edge');
  // Beside the canvas the page is as it was without the texts.
  assert.ok((await page.screenshot(left)).equals(plainLeft), 'nothing of the title is drawn to the left of the canvas');
  assert.ok((await page.screenshot(below)).equals(plainBelow), 'nothing of the word in the corner is drawn under the canvas');
});
