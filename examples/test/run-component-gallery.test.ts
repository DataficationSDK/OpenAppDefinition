/**
 * Component gallery, driven end to end through the reference host: it opens
 * without asking for anything, its nine sections each show their page, every
 * control of the core catalog is drawn on one page or another, the charts
 * say what their numbers are and mark one point picked on the page at a
 * time, cleared with its words, the formatted text on Words and figures is read
 * into every construct of its subset, the sketch offers the settings of the
 * chosen tool and draws new marks at the size set, its pen draws one path
 * through the points the pointer is dragged through, its rectangle spans a
 * drag and its eraser removes the mark under the pointer, and the form adds
 * a note only when it has a title.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hitTest } from '@openappdefinition/web';
import { start, visibleNodes } from './drive.ts';
import type { ViewNode } from './drive.ts';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const EXAMPLE = 'component-gallery';
const SECTIONS = ['Overview', 'Words and figures', 'Inputs', 'Forms and actions', 'Lists and tables', 'Charts', 'Diagrams', 'Layout', 'Canvas'];
const CORE_CONTROLS = Object.entries((JSON.parse(readFileSync(join(repo, 'catalogs/core/core.oadcatalog.json'), 'utf8')) as { contracts: Record<string, { kind: string }> }).contracts)
  .filter(([, c]) => c.kind === 'control')
  .map(([name]) => `org.openappdefinition.core:${name}`)
  .sort();

test('the gallery opens asking for nothing, with its nine pages as its sections', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  assert.equal(app.ready.ok, true, 'it opens with nothing allowed');
  assert.deepEqual(app.page.sections(), SECTIONS);
  assert.equal(app.page.view, 'overview');
});

test('every control of the core catalog is drawn on one page or another, the image once a picture is chosen', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  const seen = new Set<string>();
  for (const section of SECTIONS) {
    await app.page.chooseSection(section);
    assert.equal(app.page.section, section);
    assert.equal(app.page.titles()[0], section === 'Overview' ? 'Component gallery' : section);
    for (const n of visibleNodes(app.page.tree())) if (n.control !== null) seen.add(n.control);
  }
  assert.equal(CORE_CONTROLS.length, 30);
  // The image shows the pictures a person chooses in the file input, one for each.
  assert.deepEqual(CORE_CONTROLS.filter((c) => !seen.has(c)), ['org.openappdefinition.core:image']);
  assert.match(readFileSync(join(repo, 'examples', EXAMPLE, `${EXAMPLE}.oad.json`), 'utf8'), /"control": "core:image",\s*"each": \{\s*"in": "state\.pictures/);
});

test('the charts page ranks teams on bars laid on their side, with a unit and named axes, and the line chart shows its goal', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  await app.page.chooseSection('Charts');
  const ranking = app.page.get({ control: 'chart', where: (n) => n.props['orientation'] === 'horizontal' });
  assert.equal(ranking.props['unit'], 'hours');
  assert.equal(ranking.props['categoryLabel'], 'Team');
  assert.equal(ranking.props['valueLabel'], 'Hours volunteered');
  const line = app.page.get({ control: 'chart', where: (n) => n.props['kind'] === 'line' });
  assert.deepEqual(line.props['goal'], { value: 6000, label: 'Monthly target' });
  await app.page.event({ control: 'chart', where: (n) => n.props['orientation'] === 'horizontal' }, 'select', { index: 0, series: 'hours' });
  await app.page.waitFor((p) => p.shows('You picked Customer onboarding and training: 164 hours.'), 'what was picked');
});

test('the charts page marks the one point picked on the whole page, and forgetting it, pressing it again or Escape clears both the words and the mark', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  await app.page.chooseSection('Charts');
  const INTRO = /core:chart draws all seven of these/;
  const bar = { control: 'chart', where: (n: ViewNode) => n.props['kind'] === 'bar' && n.props['stacked'] !== true && n.props['orientation'] !== 'horizontal' };
  const pie = { control: 'chart', where: (n: ViewNode) => n.props['kind'] === 'pie' };
  // Which charts mark a point, and which: the presenter's own words for each chart's selection.
  const marked = (): string[] => app.page.findAll({ control: 'chart' }).flatMap((n) => {
    const sel = (n.display as { selected?: { items: number[]; series: string } | null } | null)?.selected;
    return sel === null || sel === undefined ? [] : [`${String(n.props['label'])}: ${sel.items.join(',')} ${sel.series}`];
  });
  assert.deepEqual(marked(), []);
  await app.page.event(bar, 'select', { index: 1, series: 'south' });
  await app.page.waitFor((p) => p.shows(/^You picked Q2, south: /m), 'the words of the pick');
  assert.deepEqual(marked(), ['Sales by quarter and region: 1 south']);
  assert.deepEqual(app.page.get(bar).props['selected'], { item: 'Q2', series: 'south' });
  // The button at the end of the first chart's title forgets the words and the mark.
  await app.page.press({ control: 'button', where: (n) => n.props['label'] === 'Forget what was picked' });
  await app.page.waitFor((p) => p.shows(INTRO), 'the introduction again');
  assert.deepEqual(marked(), []);
  // A press in another chart takes the mark there: one point of the page at a time.
  await app.page.event(bar, 'select', { index: 0, series: 'north' });
  await app.page.event(pie, 'select', { index: 2, series: 'total' });
  await app.page.waitFor((p) => p.shows(/^You picked Online: /m), 'the pie slice picked');
  assert.deepEqual(marked(), ["The year's sales by region: 2 total"]);
  // Pressing the marked slice again clears both.
  await app.page.event(pie, 'select', { index: 2, series: 'total' });
  await app.page.waitFor((p) => p.shows(INTRO), 'the introduction after a second press');
  assert.deepEqual(marked(), []);
  // Escape sends no record and clears the selection; the words go with it.
  await app.page.event(pie, 'select', { index: 0, series: 'total' });
  await app.page.waitFor((p) => p.shows(/^You picked North: /m), 'the first slice picked');
  await app.page.event(pie, 'select', { index: null, series: null });
  await app.page.waitFor((p) => p.shows(INTRO), 'the introduction after Escape');
  assert.deepEqual(marked(), []);
});

test('the formatted text on Words and figures shows every construct of its subset', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  await app.page.chooseSection('Words and figures');
  const text = visibleNodes(app.page.tree()).find((n) => n.control === 'org.openappdefinition.core:text' && n.props['format'] === 'markdown');
  assert.ok(text !== undefined, 'a formatted text is drawn');
  const display = text.display as { blocks: { kind: string; runs?: { strong?: boolean; emphasis?: boolean; code?: boolean; link?: number }[] }[]; links: string[] };
  assert.deepEqual(display.blocks.map((b) => b.kind), ['heading', 'paragraph', 'list', 'quote', 'table', 'code', 'rule', 'paragraph']);
  const runs = display.blocks[1]!.runs!;
  for (const mark of ['strong', 'emphasis', 'code', 'link'] as const) assert.ok(runs.some((r) => r[mark] !== undefined), mark);
  assert.deepEqual(display.links, ['https://example.com/guide']);
  assert.deepEqual(text.degraded, []);
});

test('the sketch offers the settings of the chosen tool, and a new mark takes the size set', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  await app.page.chooseSection('Canvas');
  const sketch = { control: 'canvas', text: 'Sketch' };
  const tool = { control: 'choice', text: 'Tool' };
  const penSize = { control: 'slider', text: 'Pen size' };
  const textSize = { control: 'choice', text: 'Text size' };
  const scene = (): Record<string, unknown>[] => app.page.get(sketch).props['scene'] as Record<string, unknown>[];
  const press = async (x: number, y: number): Promise<void> => {
    for (const phase of ['down', 'up']) await app.page.event(sketch, 'pointer', { phase, x, y, target: null });
  };

  // The pen: its size is offered, the text size is not. A dot made at the starting size, then one after the size changes.
  assert.equal(app.page.get(tool).props['value'], 'pen');
  assert.equal(app.page.get(penSize).props['value'], 6);
  assert.equal(app.page.find(textSize), undefined);
  await press(0.2, 0.3);
  await app.page.waitFor(() => scene().length === 1, 'the first mark');
  await app.page.input(penSize, 10);
  await app.page.waitFor((p) => p.get(penSize).props['value'] === 10, 'the new pen size');
  await press(0.4, 0.3);
  await app.page.waitFor(() => scene().length === 2, 'the second mark');
  assert.deepEqual(scene().map((s) => [s['kind'], (s['points'] as unknown[]).length, s['strokeWidth']]), [['path', 1, 0.024], ['path', 1, 0.04]], 'the first dot keeps its size, the second takes the new one');

  // The rectangle draws its outline at the pen size; a press without a drag leaves one of a set size around the press.
  await app.page.input(tool, 'rectangle');
  await app.page.waitFor((p) => p.get(tool).props['value'] === 'rectangle', 'the rectangle');
  assert.ok(app.page.find(penSize) !== undefined, 'the pen size is offered for the rectangle');
  await press(0.6, 0.3);
  await app.page.waitFor(() => scene().length === 3, 'the rectangle mark');
  assert.equal(scene()[2]!['strokeWidth'], 0.01);
  assert.deepEqual(corners(scene()[2]!), [[0.56, 0.22], [0.64, 0.22], [0.64, 0.38], [0.56, 0.38]]);

  // The text tool: the text size is offered instead, and new text takes it.
  await app.page.input(tool, 'text');
  await app.page.waitFor((p) => p.find(textSize) !== undefined, 'the text size');
  assert.equal(app.page.find(penSize), undefined);
  assert.equal(app.page.get(textSize).props['value'], 20);
  await app.page.input(textSize, 28);
  await app.page.waitFor((p) => p.get(textSize).props['value'] === 28, 'the large text');
  await press(0.8, 0.6);
  await app.page.waitFor(() => scene().length === 4, 'the text mark');
  assert.equal(scene()[3]!['kind'], 'text');
  assert.equal(scene()[3]!['size'], 0.07);

  // The eraser has no setting.
  await app.page.input(tool, 'eraser');
  await app.page.waitFor((p) => p.find(textSize) === undefined, 'the eraser');
  assert.equal(app.page.find(penSize), undefined);
});

/** The points of a path, each rounded to four places. */
function corners(shape: Record<string, unknown>): number[][] {
  return (shape['points'] as Record<string, unknown>[]).map((p) => rounded(p, ['x', 'y']));
}

/** The named fields of a shape, rounded to four places as a pointer's positions are. */
function rounded(shape: Record<string, unknown>, fields: string[]): number[] {
  return fields.map((f) => Math.round((shape[f] as number) * 10000) / 10000);
}

/**
 * The gallery's Canvas page with a way to press, drag and release on the
 * sketch, and to read what it draws. Each pointer event names the shape
 * under it as the web host finds it on the sketch's surface.
 */
async function sketchOf(t: Parameters<typeof start>[0]) {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  await app.page.chooseSection('Canvas');
  const sketch = { control: 'canvas', text: 'Sketch' };
  const scene = (): Record<string, unknown>[] => app.page.get(sketch).props['scene'] as Record<string, unknown>[];
  const aspect = (): number => app.page.get(sketch).props['aspect'] as number;
  const pointer = (phase: string, [x, y]: number[]): Promise<unknown> => app.page.event(sketch, 'pointer', { phase, x, y, target: hitTest(scene(), x!, y!, aspect()) });
  const kinds = (): string => scene().map((s) => s['kind']).join(' ');
  const chooseTool = async (name: string): Promise<void> => {
    await app.page.input({ control: 'choice', text: 'Tool' }, name);
    await app.page.waitFor((p) => p.get({ control: 'choice', text: 'Tool' }).props['value'] === name, `the ${name}`);
  };
  /** A press at the first point, a move to each later one, and a release at the last. */
  const drag = async (points: number[][], release = true): Promise<void> => {
    await pointer('down', points[0]!);
    for (const p of points.slice(1)) await pointer('move', p);
    if (release) await pointer('up', points[points.length - 1]!);
  };
  return { app, pointer, scene, kinds, chooseTool, drag };
}

test('the pen draws one path through the points the pointer is dragged through, while dragging and after, and a press alone leaves a dot', async (t) => {
  const { app, pointer, scene, kinds, drag } = await sketchOf(t);
  const path = [[0.2, 0.2], [0.3, 0.25], [0.4, 0.35], [0.5, 0.3]];
  const points = (s: Record<string, unknown>): number[][] => (s['points'] as Record<string, number>[]).map((p) => rounded(p, ['x', 'y']));

  // While the pointer is down, the stroke is drawn as far as it has come, in the chosen ink and at the pen size.
  await drag(path.slice(0, 2), false);
  await app.page.waitFor(() => kinds() === 'path' && points(scene()[0]!).length === 2, 'the stroke after one move');
  await pointer('move', path[2]!);
  await pointer('move', path[3]!);
  await app.page.waitFor(() => points(scene()[0]!).length === 4, 'the stroke after three moves');
  assert.equal(kinds(), 'path', 'one shape for the whole stroke');
  assert.deepEqual(points(scene()[0]!), path, 'through each point in turn');
  assert.equal(scene()[0]!['stroke'], 'accent', 'in the chosen ink');
  assert.equal(scene()[0]!['strokeWidth'], 0.024, 'at the pen size');
  assert.equal(typeof scene()[0]!['id'], 'string', 'named, for the eraser');
  assert.equal(app.page.shows('0 marks, drawing with the pen.'), true, 'the stroke is a mark once the pointer comes up');

  // The release keeps the stroke as one mark.
  await pointer('up', path[3]!);
  await app.page.waitFor((p) => p.shows('1 marks, drawing with the pen.'), 'the stroke as a mark');
  assert.deepEqual(points(scene()[0]!), path, 'the stroke is kept as it was drawn');

  // A move shorter than the pen's step adds no point.
  await drag([[0.6, 0.6], [0.601, 0.601], [0.65, 0.6]]);
  await app.page.waitFor((p) => p.shows('2 marks, drawing with the pen.'), 'the second stroke');
  assert.deepEqual(points(scene()[1]!), [[0.6, 0.6], [0.65, 0.6]]);

  // A press without a move leaves a path of one point, drawn as a dot; undo takes it away, and then each whole stroke.
  await drag([[0.7, 0.7]]);
  await app.page.waitFor((p) => p.shows('3 marks, drawing with the pen.'), 'the dot');
  assert.equal(kinds(), 'path path path');
  assert.deepEqual(points(scene()[2]!), [[0.7, 0.7]]);
  assert.equal(new Set(scene().map((s) => s['id'])).size, 3, 'each mark has an id of its own');
  await app.page.press({ control: 'button', text: 'Undo' });
  await app.page.waitFor(() => kinds() === 'path path', 'the dot undone');
  await app.page.press({ control: 'button', text: 'Undo' });
  await app.page.press({ control: 'button', text: 'Undo' });
  await app.page.waitFor(() => scene().length === 0, 'the strokes undone each as a whole');
});

test('the rectangle is dragged from one corner to the opposite one, in either direction', async (t) => {
  const { app, pointer, scene, chooseTool, drag } = await sketchOf(t);
  await chooseTool('rectangle');
  await drag([[0.1, 0.6], [0.2, 0.7], [0.3, 0.9]], false);
  await app.page.waitFor(() => scene().length === 1 && corners(scene()[0]!)[2]?.[0] === 0.3, 'the rectangle while it is dragged');
  assert.deepEqual(corners(scene()[0]!), [[0.1, 0.6], [0.3, 0.6], [0.3, 0.9], [0.1, 0.9]]);
  assert.deepEqual([scene()[0]!['kind'], scene()[0]!['closed'], scene()[0]!['fill']], ['path', true, undefined], 'a closed path without a fill, which is under the pointer at its outline only');
  const id = scene()[0]!['id'];
  assert.equal(typeof id, 'string', 'named, for the eraser');
  await pointer('up', [0.3, 0.9]);
  assert.equal(scene()[0]!['id'], id, 'the rectangle keeps its name while it is dragged');
  await drag([[0.9, 0.5], [0.7, 0.1]]);
  await app.page.waitFor((p) => p.shows('2 marks, drawing with the rectangle.'), 'both rectangles');
  assert.deepEqual(scene().map(corners), [[[0.1, 0.6], [0.3, 0.6], [0.3, 0.9], [0.1, 0.9]], [[0.9, 0.5], [0.7, 0.5], [0.7, 0.1], [0.9, 0.1]]]);
});

test('the eraser takes away the mark under the pointer, by the name of its shape: a stroke where its line is, a rectangle at its outline, text where it is', async (t) => {
  const { app, scene, kinds, chooseTool, drag } = await sketchOf(t);
  await drag([[0.1, 0.5], [0.2, 0.5], [0.3, 0.5], [0.4, 0.5]]);
  await drag([[0.8, 0.2]]);
  await chooseTool('rectangle');
  await drag([[0.6, 0.6], [0.9, 0.9]]);
  await chooseTool('text');
  await drag([[0.2, 0.85]]);
  await app.page.waitFor((p) => p.shows('4 marks, drawing with the text tool.'), 'a stroke, a dot, a rectangle and text');
  await chooseTool('eraser');
  // A drag over empty space takes nothing away; one down across the stroke takes the stroke and only it.
  await drag([[0.3, 0.1], [0.3, 0.3], [0.5, 0.4]]);
  assert.equal(kinds(), 'path path path text', 'nothing is under the pointer');
  await drag([[0.3, 0.3], [0.3, 0.42], [0.3, 0.49], [0.3, 0.56], [0.3, 0.7]]);
  await app.page.waitFor((p) => p.shows('3 marks, drawing with the eraser.'), 'the stroke erased');
  assert.equal(kinds(), 'path path text');
  assert.deepEqual(rounded((scene()[0]!['points'] as Record<string, number>[])[0]!, ['x', 'y']), [0.8, 0.2], 'the dot is left');
  // Inside the rectangle nothing is under the pointer, so a stroke drawn in it could be erased alone; a drag across its lower side takes it away.
  await drag([[0.75, 0.75]]);
  assert.equal(kinds(), 'path path text', 'the inside of the rectangle is not the rectangle');
  await drag([[0.75, 0.8], [0.75, 0.895], [0.75, 0.95]]);
  await app.page.waitFor((p) => p.shows('2 marks, drawing with the eraser.'), 'the rectangle erased');
  // A press on the text.
  assert.equal(kinds(), 'path text');
  await drag([[0.2, 0.85]]);
  await app.page.waitFor((p) => p.shows('1 marks, drawing with the eraser.'), 'the text erased');
  assert.equal(kinds(), 'path');
});

test('the form adds a note only once it has a title', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  await app.page.chooseSection('Forms and actions');
  await app.page.submit();
  assert.equal(app.page.shows('No notes yet. Add one with the form above.'), true, 'an empty title adds nothing');
  await app.page.input({ control: 'textInput', text: 'Title' }, 'Ask about the venue');
  await app.page.submit();
  await app.page.waitFor((p) => p.shows('Ask about the venue'), 'the note in the list');
  assert.equal(app.page.shows('No notes yet. Add one with the form above.'), false);
});

test('the pieces are placements of one symbol in five colors, and Next stop moves the marker, which the canvas glides there', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: 'none' });
  await app.page.chooseSection('Canvas');
  const board = { control: 'canvas', text: 'Pieces and a marker' };
  const props = (): Record<string, unknown> => app.page.get(board).props;
  const scene = (): Record<string, unknown>[] => props()['scene'] as Record<string, unknown>[];
  const marker = (): Record<string, unknown> => scene().find((s) => s['id'] === 'marker')!;
  assert.equal(props()['motion'], 'slow');
  assert.deepEqual(Object.keys(props()['symbols'] as object), ['piece']);
  const pieces = scene().filter((s) => s['kind'] === 'use' && s['id'] === undefined);
  assert.deepEqual(pieces.map((s) => s['color']), ['category1', 'category2', 'category3', 'category5', 'category7']);
  assert.deepEqual(pieces.map((s) => s['rotation'] ?? 0), [0, 0, 45, 0, 0], 'one is turned');
  assert.equal(new Set(pieces.map((s) => s['scale'])).size, 2, 'one is larger');
  assert.deepEqual(app.page.get(board).degraded, []);
  assert.equal(marker()['x'], 0.575);
  const x = marker()['x'] as number;
  const y = marker()['y'] as number;
  assert.equal(hitTest(scene(), x, y, 2.4, undefined, props()['symbols']), 'marker', 'the marker is found where the scene puts it');
  for (const [presses, at] of [[1, 0.65875], [4, 0.91], [5, 0.575]] as const) {
    while ((((marker()['x'] as number) - 0.575) / 0.08375).toFixed(0) !== String(presses % 5)) {
      const before = marker()['x'];
      await app.page.press({ control: 'button', text: 'Next stop' });
      await app.page.waitFor(() => marker()['x'] !== before, 'the marker moves');
    }
    assert.ok(Math.abs((marker()['x'] as number) - at) < 1e-9, `after ${presses} presses the marker is at ${at}`);
    assert.ok(scene().some((s) => s['text'] === `Stop ${(presses % 5) + 1} of 5`), 'the words under the line say the stop');
  }
});
