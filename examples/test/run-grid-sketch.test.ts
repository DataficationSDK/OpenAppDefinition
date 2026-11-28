/**
 * Grid Sketch, driven end to end through the reference host: it opens on a
 * drawing on three layers without asking for anything; squares are painted
 * and erased with pointer events on the picture's canvas, a colour is chosen
 * on the palette's canvas and a tool in the picture's header; layers are
 * added, hidden, chosen and renamed; undo and redo; clearing a layer and
 * starting a new picture ask first; and the picture is saved as an SVG file
 * the person names, with nothing asked beyond that.
 *
 * The test reads the picture from the shapes the canvas is given, as a page
 * draws them: the topmost painted shape over the middle of a square is its
 * colour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exampleDefinition, start } from './drive.ts';
import type { Page } from './drive.ts';

interface Layer {
  id: string;
  name: string;
  visible: boolean;
  pixels: string;
}

const DEFINITION = JSON.parse(readFileSync(exampleDefinition('grid-sketch'), 'utf8')) as {
  state: { side: { initial: number }; layers: { initial: Layer[] }; palette: { derive: string } };
};
const SIDE = DEFINITION.state.side.initial;
const LAYERS = DEFINITION.state.layers.initial;
/** The palette's names by the one-character key a layer's text uses. */
const NAMES = new Map([...DEFINITION.state.palette.derive.matchAll(/'key':\s*'(.)',\s*'name':\s*'([A-Za-z]+)'/g)].map((m) => [m[1]!, m[2]!]));

/** What the opening drawing shows in each square, top layer first: a colour's name, or null. */
function openingAt(x: number, y: number): string | null {
  for (const l of [...LAYERS].reverse()) {
    const k = l.pixels[y * SIDE + x]!;
    if (k !== '.') return NAMES.get(k) ?? null;
  }
  return null;
}

interface Shape {
  kind: string;
  id?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  fill?: string;
}

function scene(page: Page): Shape[] {
  return page.get('picture').props['scene'] as unknown as Shape[];
}

/** Squares on each side, from the picture's name. */
function side(page: Page): number {
  return Number(/^Picture, (\d+) by \1$/.exec(String(page.get('picture').props['label']))![1]);
}

/** The colour that shows in a square, by its palette name, or null for an empty square. */
function colourAt(page: Page, x: number, y: number): string | null {
  const n = side(page);
  const cx = (x + 0.5) / n;
  const cy = (y + 0.5) / n;
  const over = scene(page).filter((s) => s.kind === 'rect' && s.fill?.startsWith('paint') === true && cx >= s.x && cx <= s.x + (s.width ?? 0) && cy >= s.y && cy <= s.y + (s.height ?? 0));
  return over.length === 0 ? null : over[over.length - 1]!.fill!.slice('paint'.length);
}

function painted(page: Page): number {
  const n = side(page);
  let count = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (colourAt(page, x, y) !== null) count++;
  return count;
}

/** Where the middle of a square is, as the canvas reports a pointer. */
function at(page: Page, x: number, y: number): { x: number; y: number } {
  const n = side(page);
  return { x: (x + 0.5) / n, y: (y + 0.5) / n };
}

async function pointer(page: Page, phase: 'down' | 'move' | 'up', x: number, y: number): Promise<void> {
  assert.deepEqual(await page.event('picture', 'pointer', { phase, ...at(page, x, y), target: null }), { ok: true });
}

async function press(page: Page, x: number, y: number): Promise<void> {
  await pointer(page, 'down', x, y);
  await pointer(page, 'up', x, y);
}

const TOOL = { control: 'choice', where: (n: { props: Record<string, unknown> }) => n.props['label'] === 'Tool' };

async function chooseTool(page: Page, tool: string): Promise<void> {
  assert.deepEqual(await page.input(TOOL, tool), { ok: true });
}

async function chooseColour(page: Page, name: string): Promise<void> {
  assert.deepEqual(await page.event('palette', 'pointer', { phase: 'down', x: 0.5, y: 0.5, target: name }), { ok: true });
}

/** The layer rows from the top one down, as the list shows them: name, shown, and the note beside it. */
function layerRows(page: Page): string[] {
  const items = page.get({ control: 'list' }).slots['item'] as unknown as { nodes: { children: { props: Record<string, unknown> }[] }[] }[];
  return items.map((i) => {
    const [toggle, note] = i.nodes[0]!.children;
    return `${String(toggle!.props['label'])} ${toggle!.props['value'] === true ? 'shown' : 'hidden'}: ${String(note!.props['value'])}`;
  });
}

function button(label: string): { control: string; where: (n: { props: Record<string, unknown> }) => boolean } {
  return { control: 'button', where: (n) => n.props['label'] === label };
}

function enabled(page: Page, label: string): boolean {
  return page.get(button(label)).disabled !== true;
}

test('it opens on a cactus in a pot drawn on three layers, asking for nothing, with the pencil in pink on the top layer', async (t) => {
  const app = await start(t, { example: 'grid-sketch' });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.equal(side(page), 16);
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) assert.equal(colourAt(page, x, y), openingAt(x, y), `square ${x}, ${y}`);
  const count = painted(page);
  assert.ok(count > 60, 'a drawing that fills a good part of the grid');
  assert.deepEqual(layerRows(page), ['Details shown: Painting here', 'Cactus shown: 51 squares', 'Pot shown: 32 squares']);
  assert.equal(page.get(TOOL).props['value'], 'pencil');
  assert.match(String(page.get('picture').props['summary']), new RegExp(`^Picture of 16 by 16 squares, ${count} painted in .*Pencil, colour Pink, on layer Details\\.`));
  assert.ok(page.shows(/^Pencil in Pink on Details: press or drag to paint\./), 'the line under the picture says what a press does');
  assert.equal(enabled(page, 'Undo'), false, 'nothing to undo yet');
  assert.equal(enabled(page, 'Save as SVG'), true);
});

test('a press paints one square, a drag paints a line with no gaps, and the eraser clears what it passes over', async (t) => {
  const app = await start(t, { example: 'grid-sketch' });
  const page = app.page;
  assert.equal(colourAt(page, 0, 0), null);
  await press(page, 0, 0);
  assert.equal(colourAt(page, 0, 0), 'Pink');
  assert.equal(colourAt(page, 1, 0), null, 'one square only');

  // A drag reported at its two ends and one point between still paints every square on the way.
  await pointer(page, 'down', 0, 15);
  await pointer(page, 'move', 6, 15);
  await pointer(page, 'move', 15, 15);
  await pointer(page, 'up', 15, 15);
  for (let x = 0; x <= 15; x++) assert.equal(colourAt(page, x, 15), 'Pink', `square ${x}, 15`);

  // The line is on the top layer, Details, over the pot's base on the Pot layer: the eraser on Details clears only the line, and the base shows again.
  await chooseTool(page, 'eraser');
  await pointer(page, 'down', 0, 15);
  await pointer(page, 'move', 15, 15);
  await pointer(page, 'up', 15, 15);
  for (let x = 0; x <= 15; x++) assert.equal(colourAt(page, x, 15), openingAt(x, 15), `square ${x}, 15 after erasing`);
  assert.equal(colourAt(page, 0, 0), 'Pink', 'the square away from the stroke is kept');
});

test('a colour is chosen on the palette, the fill paints the touching area, and the picker takes a colour and returns to the pencil', async (t) => {
  const app = await start(t, { example: 'grid-sketch' });
  const page = app.page;
  await chooseColour(page, 'Sky');
  assert.match(String(page.get('palette').props['summary']), /^Sky is chosen, colour \d+ of 32\.$/);
  await press(page, 0, 0);
  assert.equal(colourAt(page, 0, 0), 'Sky');

  // The fill on the top layer paints its empty area that touches the square: everywhere the Details layer is empty.
  await chooseTool(page, 'fill');
  await chooseColour(page, 'Ice');
  const before = painted(page);
  await press(page, 15, 0);
  assert.equal(colourAt(page, 15, 0), 'Ice');
  assert.equal(colourAt(page, 0, 0), 'Sky', 'a square of another colour on the layer stops the fill');
  assert.equal(colourAt(page, 7, 2), 'Yellow', 'the flower on the same layer is kept');
  assert.ok(painted(page) > before + 100, 'the area is filled');

  await chooseTool(page, 'picker');
  await press(page, 7, 2);
  assert.equal(page.get(TOOL).props['value'], 'pencil', 'back to the pencil');
  assert.match(String(page.get('palette').props['summary']), /^Yellow is chosen/);
});

test('layers: one is added and painted on, hidden and shown, renamed, and the one below is chosen', async (t) => {
  const app = await start(t, { example: 'grid-sketch' });
  const page = app.page;
  assert.deepEqual(await page.press(button('Add layer')), { ok: true });
  assert.deepEqual(layerRows(page), ['Layer 4 shown: Painting here', 'Details shown: 14 squares', 'Cactus shown: 51 squares', 'Pot shown: 32 squares']);
  await press(page, 0, 0);
  assert.equal(colourAt(page, 0, 0), 'Pink');

  // Hiding the new layer takes its square out of the picture; showing it brings it back.
  assert.deepEqual(await page.event({ control: 'toggle', where: (n) => n.props['label'] === 'Layer 4' }, 'change', { value: false }), { ok: true });
  assert.equal(colourAt(page, 0, 0), null);
  assert.equal(layerRows(page)[0], 'Layer 4 hidden: Painting here');
  assert.deepEqual(await page.event({ control: 'toggle', where: (n) => n.props['label'] === 'Layer 4' }, 'change', { value: true }), { ok: true });
  assert.equal(colourAt(page, 0, 0), 'Pink');

  // Hiding the Cactus layer leaves the flower floating over the pot.
  assert.deepEqual(await page.event({ control: 'toggle', where: (n) => n.props['label'] === 'Cactus' }, 'change', { value: false }), { ok: true });
  assert.equal(colourAt(page, 7, 7), null, 'the stem is gone');
  assert.equal(colourAt(page, 7, 2), 'Yellow', 'the flower stays');

  assert.deepEqual(await page.input({ control: 'textInput' }, 'Sky'), { ok: true });
  assert.deepEqual(await page.submit(), { ok: true });
  assert.equal(layerRows(page)[0], 'Sky shown: Painting here');

  // Pressing a row chooses the layer painted on.
  assert.deepEqual(await page.event({ control: 'list' }, 'select', { index: 3 }), { ok: true });
  assert.deepEqual(layerRows(page).slice(2), ['Cactus hidden: Hidden, 51 squares', 'Pot shown: Painting here']);
  assert.ok(page.shows(/^Pencil in Pink on Pot:/));
});

test('undo and redo step through strokes, and clearing a layer asks first and is undone too', async (t) => {
  const app = await start(t, { example: 'grid-sketch', prompts: 'test' });
  const page = app.page;
  await press(page, 0, 0);
  await press(page, 1, 0);
  assert.deepEqual(await page.press(button('Undo')), { ok: true });
  assert.deepEqual([colourAt(page, 0, 0), colourAt(page, 1, 0)], ['Pink', null]);
  assert.deepEqual(await page.press(button('Undo')), { ok: true });
  assert.equal(colourAt(page, 0, 0), null);
  assert.equal(enabled(page, 'Undo'), false);
  assert.deepEqual(await page.press(button('Redo')), { ok: true });
  assert.deepEqual([colourAt(page, 0, 0), colourAt(page, 1, 0)], ['Pink', null]);

  // Clear layer: declined, nothing changes; accepted, the Details layer is empty; undo brings it back.
  const declined = page.press(button('Clear layer'));
  const ask = await page.nextQuestion();
  assert.equal(ask.action, 'clearLayer');
  assert.match(String(ask.message), /Details/);
  assert.deepEqual(await ask.answer(false), { ok: true });
  const no = await declined;
  assert.equal(no.ok, false);
  assert.equal(colourAt(page, 7, 2), 'Yellow', 'nothing was cleared');

  const accepted = page.press(button('Clear layer'));
  assert.deepEqual(await (await page.nextQuestion()).answer(true), { ok: true });
  assert.deepEqual(await accepted, { ok: true });
  assert.equal(colourAt(page, 7, 2), null, 'the flower is gone');
  assert.equal(colourAt(page, 0, 0), null);
  assert.equal(colourAt(page, 7, 7), openingAt(7, 7), 'the layers below are kept');
  assert.deepEqual(await page.press(button('Undo')), { ok: true });
  assert.equal(colourAt(page, 7, 2), 'Yellow');
  assert.equal(colourAt(page, 0, 0), 'Pink');
});

test('a new picture asks first and starts empty on three new layers; undo brings the drawing back', async (t) => {
  const app = await start(t, { example: 'grid-sketch', prompts: 'test' });
  const page = app.page;
  assert.deepEqual(await page.input({ control: 'choice', where: (n) => n.props['label'] === 'Size of a new picture' }, 24), { ok: true });
  const asked = page.press(button('New picture'));
  const ask = await page.nextQuestion();
  assert.match(String(ask.message), /^Start a new picture of 24 by 24 squares\?/);
  assert.deepEqual(await ask.answer(true), { ok: true });
  assert.deepEqual(await asked, { ok: true });
  assert.equal(side(page), 24);
  assert.equal(painted(page), 0);
  assert.deepEqual(layerRows(page), ['Layer 3 shown: 0 squares', 'Layer 2 shown: 0 squares', 'Layer 1 shown: Painting here']);
  assert.equal(enabled(page, 'Save as SVG'), false, 'an empty picture is not saved');

  assert.deepEqual(await page.press(button('Undo')), { ok: true });
  assert.equal(side(page), 16);
  assert.equal(colourAt(page, 7, 2), 'Yellow');
  assert.deepEqual(layerRows(page).map((r) => r.split(' ')[0]), ['Details', 'Cactus', 'Pot']);
});

test('saving hands the page an SVG of the picture as it shows, under the name the person gives, and asks nothing else', async (t) => {
  const app = await start(t, { example: 'grid-sketch', prompts: 'test' });
  const page = app.page;
  // Hidden layers are left out of the file.
  assert.deepEqual(await page.event({ control: 'toggle', where: (n) => n.props['label'] === 'Details' }, 'change', { value: false }), { ok: true });
  const saving = page.press(button('Save as SVG'));
  const step = await page.step();
  assert.equal(step.kind, 'saveFile');
  assert.equal(page.questions().length, 0, 'no permission question');
  const svg = step.bytes().toString('utf8');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 16 16" width="256" height="256"/);
  assert.ok(svg.includes('fill="#d79a62"'), 'the pot is in it, with the colour of the design system');
  assert.ok(!svg.includes('fill="#e67fb4"'), 'the flower on the hidden layer is not');
  await step.done('cactus.svg');
  assert.deepEqual(await saving, { ok: true });
});
