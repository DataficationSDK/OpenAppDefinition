/**
 * A canvas in an app read from right to left, in a real browser: a scene of
 * texts at the start, the center and the end, in Latin, in Arabic and mixed,
 * two of them in a group with a shadow, draws the same pixels with
 * `dir="rtl"` on the app's region as without it; every text is drawn, on the
 * canvas and on the detached layer of the shadowed group alike, in the
 * direction of its own first strong character and aligned by the physical
 * side its `align` names. A pointer press is reported at the same place in
 * both directions, a turned text turns around its middle, where the pointer
 * finds it, keys reach the app by their own names in both directions, and
 * the tip of a tool in the strip opens toward the drawing, on the side the
 * strip is on. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';

type Json = Record<string, unknown>;

const text = (t: string, x: number, y: number, align: 'start' | 'center' | 'end', extra: Json = {}): Json => ({ kind: 'text', text: t, x, y, size: 0.04, align, fill: 'text', ...extra });

const SCENE: Json[] = [
  { kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'surface' },
  text('Level 3!', 0.04, 0.12, 'start'),
  text('Level 3!', 0.5, 0.12, 'center'),
  text('Level 3!', 0.96, 0.12, 'end'),
  text('مرحبا بالعالم!', 0.04, 0.3, 'start'),
  text('مرحبا بالعالم!', 0.5, 0.3, 'center'),
  text('مرحبا بالعالم!', 0.96, 0.3, 'end'),
  text('النتيجة: 42 points.', 0.04, 0.48, 'start'),
  text('Score: ٤٢ نقطة!', 0.96, 0.48, 'end'),
  {
    kind: 'group',
    x: 0.1,
    y: 0.3,
    shadow: 'medium',
    shapes: [
      { kind: 'rect', x: 0, y: 0, width: 0.8, height: 0.16, radius: 0.02, fill: 'surfaceSunken' },
      text('(Level 3!)', 0.02, 0.05, 'start'),
      text('الوقت (ثانية)', 0.78, 0.05, 'end'),
    ],
  },
];

/** What the texts of the scene are, and the direction each is read in. */
const DIRECTIONS: Record<string, 'ltr' | 'rtl'> = {
  'Level 3!': 'ltr',
  'مرحبا بالعالم!': 'rtl',
  'النتيجة: 42 points.': 'rtl',
  'Score: ٤٢ نقطة!': 'ltr',
  '(Level 3!)': 'ltr',
  'الوقت (ثانية)': 'rtl',
};

function definition(scene: Json[], aspect: number): Json {
  return {
    oad: '0.2',
    id: 'com.example.canvas-direction',
    version: '1.0.0',
    meta: { name: 'Canvas texts', description: 'Texts on a canvas in either direction.', icon: 'edit' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: {
      target: { type: 'string?', description: 'The named shape under the pointer when it last went down.' },
      at: { type: 'number?', description: 'How far across the pointer last went down.' },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Canvas texts',
            body: {
              control: 'core:canvas',
              props: { label: 'Texts', aspect, scene },
              on: { pointer: [{ set: 'state.target', to: '=event.target' }, { set: 'state.at', to: '=event.x' }] },
            },
          },
        },
      },
    },
  };
}

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/drawn-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

const BOARD = `window.__q('canvas.oad-c-canvas-board')`;

/** Draws the canvas again at the size it has, by a change of the window's width and back. */
async function redraw(): Promise<void> {
  await page.size(700, 900);
  await page.settle(80);
  await page.size(720, 900);
  await page.settle(120);
}

/** Keeps the board's pixels in the page under a name, and says how large the board is. */
const keep = (name: string): Promise<{ w: number; h: number }> =>
  page.eval(`(() => { const c = ${BOARD}; window['__px_' + ${JSON.stringify(name)}] = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; return { w: c.width, h: c.height }; })()`);

/** How many bytes differ between two kept pictures, and how many pixels are not the background. */
const compare = (a: string, b: string): Promise<{ differ: number; inked: number }> =>
  page.eval(`(() => { const p = window['__px_' + ${JSON.stringify(a)}]; const q = window['__px_' + ${JSON.stringify(b)}]; if (p.length !== q.length) return { differ: -1, inked: 0 }; let differ = 0; let inked = 0; for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) differ++; for (let i = 0; i < p.length; i += 4) if (p[i] !== p[0] || p[i + 1] !== p[1] || p[i + 2] !== p[2]) inked++; return { differ, inked }; })()`);

const setDirection = async (dir: 'ltr' | 'rtl' | null, lang: string | null): Promise<void> => {
  assert.equal(await page.eval<boolean>(`window.__direction(${JSON.stringify(dir)}, ${JSON.stringify(lang)})`), true);
};

interface DrawnText {
  text: string;
  direction: string;
  align: string;
  attached: boolean;
}

test('a scene of texts draws the same pixels in an app read from right to left, each text in the direction of its own words on every context', { skip: SKIP, timeout: 120_000 }, async () => {
  await page.size(720, 900);
  await page.open({ definition: definition(SCENE, 2), mode: 'light', ready: 'canvas.oad-c-canvas-board' });
  await redraw();
  await page.eval('window.__drawnTexts()');
  await redraw();
  const size = await keep('ltr');
  const ltrTexts = await page.eval<DrawnText[]>('window.__drawnTexts()');
  await setDirection('rtl', 'ar');
  await redraw();
  assert.deepEqual(await keep('rtl'), size);
  const rtlTexts = await page.eval<DrawnText[]>('window.__drawnTexts()');
  const { differ, inked } = await compare('ltr', 'rtl');
  assert.ok(inked > 2000, `the scene is drawn (${inked} pixels inked)`);
  assert.equal(differ, 0, 'the same pixels in both directions');
  for (const drawn of [ltrTexts, rtlTexts]) {
    assert.ok(drawn.some((d) => !d.attached), 'the shadowed group is drawn on a detached layer');
    for (const t of Object.keys(DIRECTIONS)) assert.ok(drawn.some((d) => d.text === t), `${t} is drawn`);
    for (const d of drawn) {
      assert.equal(d.direction, DIRECTIONS[d.text], `${d.text} is drawn ${DIRECTIONS[d.text]}`);
      assert.ok(['left', 'right', 'center'].includes(d.align), `${d.text} is aligned by a side, not ${d.align}`);
    }
  }
  // Back to no direction at all: the same picture again.
  await setDirection(null, null);
  await redraw();
  await keep('none');
  assert.equal((await compare('ltr', 'none')).differ, 0);
});

/** Where on the screen a point of the board is, from fractions of its width and height. */
async function onScreen(fx: number, fy: number): Promise<{ x: number; y: number }> {
  const b = await page.box(BOARD);
  return { x: b.left + b.width * fx, y: b.top + b.height * fy };
}

test('a press is reported where it is in both directions, and a turned text turns around its middle, where the pointer finds it', { skip: SKIP, timeout: 120_000 }, async () => {
  const turned = { ...text('Turned text', 0.3, 0.5, 'start', { id: 'turned', rotation: 90, size: 0.06 }) };
  await page.size(720, 900);
  await page.open({ definition: definition([{ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'surface' }, turned], 1), mode: 'light', ready: 'canvas.oad-c-canvas-board' });
  await page.settle(120);
  const { w, h } = await keep('turned');
  // The ink of the turned text: its box on the board, in pixels.
  const ink = await page.eval<{ minX: number; maxX: number; minY: number; maxY: number }>(`(() => { const p = window.__px_turned; let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1; for (let y = 0; y < ${h}; y++) for (let x = 0; x < ${w}; x++) { const i = (y * ${w} + x) * 4; if (Math.abs(p[i] - p[0]) + Math.abs(p[i + 1] - p[1]) + Math.abs(p[i + 2] - p[2]) > 60) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; } } return { minX, maxX, minY, maxY }; })()`);
  assert.ok(ink.maxY - ink.minY > (ink.maxX - ink.minX) * 2, 'the text stands on its side');
  const midY = (ink.minY + ink.maxY) / 2 / h;
  const midX = (ink.minX + ink.maxX) / 2 / w;
  // Turned around the middle of its box, the text's middle stays level with its anchor, to the right of it by half its length.
  assert.ok(Math.abs(midY - 0.5) < 0.03, `the turned text's middle is at ${midY.toFixed(3)} of the height, level with its anchor`);
  assert.ok(Math.abs(midX - 0.3 - (ink.maxY - ink.minY) / 2 / w) < 0.03, `the turned text's middle is at ${midX.toFixed(3)} of the width`);
  for (const [dir, lang] of [[null, null], ['rtl', 'ar']] as const) {
    await setDirection(dir, lang);
    await page.settle(60);
    const p = await onScreen(midX, midY);
    await page.mouse('move', p);
    await page.mouse('down', p);
    await page.mouse('up', p);
    await page.settle(120);
    const state = await page.eval<{ target: string | null; at: number | null }>('window.__state()');
    assert.equal(state.target, 'turned', `the press on the middle of the turned text finds it (${dir ?? 'no direction'})`);
    assert.ok(Math.abs((state.at ?? -1) - midX) < 0.01, `the press is reported at ${state.at}, where it was (${dir ?? 'no direction'})`);
  }
});

test('keys reach the app by the names they have on the keyboard in both directions, and the tip of a tool opens toward the drawing', { skip: SKIP, timeout: 120_000 }, async () => {
  const d = definition([{ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'surface' }], 2) as { state: Json; surfaces: { visual: { views: { home: { body: Json } } } } };
  d.state['key'] = { type: 'string?', description: 'The last key that went down.' };
  const body = d.surfaces.visual.views.home.body;
  body['props'] = { ...(body['props'] as Json), keys: ['ArrowLeft', 'ArrowRight'] };
  body['on'] = { key: { set: 'state.key', to: "=event.phase == 'down' ? event.key : state.key" } };
  body['slots'] = { tools: { control: 'core:button', props: { label: 'Start again', icon: 'undo', iconOnly: true, emphasis: 'low' } } };
  await page.size(1280, 900);
  await page.open({ definition: d, mode: 'light', ready: '.oad-c-canvas-tools .oad-c-button-tip' });
  // The harness types no arrow keys to the left and right: the board is given them as it would hear them.
  const press = async (key: string): Promise<string | null> => {
    await page.eval(`(() => { const b = ${BOARD}; b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); b.dispatchEvent(new KeyboardEvent('keyup', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); return true; })()`);
    await page.settle(120);
    return (await page.eval<{ key: string | null }>('window.__state()')).key;
  };
  const sides = async (): Promise<{ tip: { left: number; right: number }; button: { left: number; right: number } }> => ({
    tip: await page.box(`window.__q('.oad-c-canvas-tools .oad-c-button-tip')`),
    button: await page.box(`window.__q('.oad-c-canvas-tools .oad-c-button')`),
  });
  assert.equal(await press('ArrowLeft'), 'ArrowLeft');
  assert.equal(await press('ArrowRight'), 'ArrowRight');
  const ltr = await sides();
  assert.ok(ltr.tip.left >= ltr.button.right, 'the tip opens to the right of its tool, toward the drawing');
  await setDirection('rtl', 'ar');
  await page.settle(80);
  assert.equal(await press('ArrowLeft'), 'ArrowLeft');
  assert.equal(await press('ArrowRight'), 'ArrowRight');
  const rtl = await sides();
  assert.ok(rtl.tip.right <= rtl.button.left, 'the tip opens to the left of its tool, toward the drawing');
});
