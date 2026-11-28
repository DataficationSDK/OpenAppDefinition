/**
 * Component gallery, driven end to end through the reference host: it opens
 * without asking for anything, its nine sections each show their page, every
 * control of the core catalog is drawn on one page or another, the charts
 * say what their numbers are, the formatted text on Words and figures is read
 * into every construct of its subset, the sketch offers the settings of the
 * chosen tool and draws new marks at the size set, and the form adds a note
 * only when it has a title.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, visibleNodes } from './drive.ts';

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
  const press = (x: number, y: number): Promise<unknown> => app.page.event(sketch, 'pointer', { phase: 'down', x, y, target: null });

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
  assert.deepEqual(scene().map((s) => [s['kind'], s['r']]), [['circle', 0.012], ['circle', 0.02]], 'the first dot keeps its size, the second takes the new one');

  // The rectangle draws its outline at the pen size.
  await app.page.input(tool, 'rectangle');
  await app.page.waitFor((p) => p.get(tool).props['value'] === 'rectangle', 'the rectangle');
  assert.ok(app.page.find(penSize) !== undefined, 'the pen size is offered for the rectangle');
  await press(0.6, 0.3);
  await app.page.waitFor(() => scene().length === 3, 'the rectangle mark');
  assert.equal(scene()[2]!['strokeWidth'], 0.01);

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
