/**
 * Rosette, driven end to end through the reference host: it opens on twelve
 * almond petals in three rings without asking for anything; each slider and
 * the palette change the picture the canvas is given, in a way the canvas's
 * motion can carry (every ring and every petal keeps its name, so the host
 * glides it to its new place); settings outside the sliders' range are
 * refused; Surprise me goes through its chosen patterns in turn and Start
 * again goes back to the opening; and the last pattern is kept when the app
 * is opened again.
 *
 * The test reads the picture from the scene and the symbols the canvas is
 * given, as a page draws them, and the words a screen reader hears from the
 * canvas's summary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check } from '@openappdefinition/core';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { exampleDefinition, start } from './drive.ts';
import type { Page } from './drive.ts';

const PATH = exampleDefinition('rosette');
const DEFINITION = JSON.parse(readFileSync(PATH, 'utf8')) as { state: { surprises: { derive: string } } };
/** The patterns Surprise me shows, in order, read from the definition. */
const SURPRISES = [...DEFINITION.state.surprises.derive.matchAll(/\{petals: (\d+), rings: (\d+), point: ([\d.]+), turn: (\d+), palette: '(\w+)'\}/g)].map((m) => ({ petals: Number(m[1]), rings: Number(m[2]), point: Number(m[3]), turn: Number(m[4]), palette: m[5]! }));

interface PathPoint {
  x: number;
  y: number;
  c1x?: number;
  c1y?: number;
  c2x?: number;
  c2y?: number;
}

interface Shape {
  kind: string;
  id?: string;
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  symbol?: string;
  color?: string;
  shadow?: string;
  points?: PathPoint[];
  shapes?: Shape[];
}

function canvas(page: Page): { scene: Shape[]; symbols: Record<string, Shape[]>; summary: string; motion: unknown } {
  const props = page.get('rosette').props;
  return { scene: props['scene'] as unknown as Shape[], symbols: props['symbols'] as unknown as Record<string, Shape[]>, summary: String(props['summary']), motion: props['motion'] };
}

function rings(page: Page): Shape[] {
  return canvas(page).scene.filter((s) => s.kind === 'group' && s.id?.startsWith('ring') === true);
}

/** The petal's outline: its two points, the base and the tip. */
function outline(page: Page): PathPoint[] {
  const path = canvas(page).symbols['petal']!.find((s) => s.kind === 'path')!;
  return path.points!;
}

/** Shapes drawn in all, as the canvas counts them: a group and a placement count once, and what they hold again for every placement. */
function drawn(shapes: readonly Shape[], symbols: Record<string, Shape[]>): number {
  let n = 0;
  for (const s of shapes) {
    n += 1;
    if (s.kind === 'group') n += drawn(s.shapes ?? [], symbols);
    if (s.kind === 'use') n += drawn(symbols[s.symbol!] ?? [], symbols);
  }
  return n;
}

function slider(label: string): { control: string; where: (n: { props: Record<string, unknown> }) => boolean } {
  return { control: 'slider', where: (n) => n.props['label'] === label };
}

async function move(page: Page, label: string, value: number): Promise<void> {
  assert.deepEqual(await page.event(slider(label), 'change', { value }), { ok: true });
}

async function press(page: Page, label: string): Promise<void> {
  assert.deepEqual(await page.press({ control: 'button', where: (n) => n.props['label'] === label }), { ok: true });
}

const PALETTE = { control: 'choice', where: (n: { props: Record<string, unknown> }) => n.props['label'] === 'Palette' };
/** The shape of a petal, a choice of five named steps. */
const SHAPE = { control: 'choice', where: (n: { props: Record<string, unknown> }) => n.props['label'] === 'Petal' };

test('the definition checks with no error and no warning', async () => {
  const registry = await loadRegistryFromDirectory(new URL('../../catalogs', import.meta.url).pathname);
  const { ok, diagnostics } = check(JSON.parse(readFileSync(PATH, 'utf8')), registry);
  assert.equal(ok, true);
  assert.deepEqual(diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`), []);
});

test('it opens on twelve almond petals in three rings, asking for nothing, and says so in words', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  const c = canvas(page);
  assert.equal(c.summary, '12 petals in 3 rings, almond, turned 15 degrees, in the palette Dusk');
  assert.deepEqual(c.motion, { over: 'PT0.6S', ease: 'smooth' }, 'the canvas glides what changes');

  // Three rings, the outer one first, each a little smaller and turned against the one outside it, in the palette's colors.
  const r = rings(page);
  assert.deepEqual(r.map((g) => g.id), ['ring0', 'ring1', 'ring2']);
  assert.deepEqual(r.map((g) => g.rotation), [0, 15, 30]);
  for (let k = 1; k < r.length; k++) assert.ok(r[k]!.scale! < r[k - 1]!.scale!, `ring ${k} is smaller than the ring outside it`);
  assert.deepEqual(r.map((g) => g.shapes![0]!.color), ['category7', 'category5', 'category8']);
  for (const g of r) {
    assert.equal(g.shadow, 'low', 'one level of shadow for the rings, the things of one kind that lie on each other');
    // The petal is drawn once, as a symbol, and placed twelve times round the middle, evenly.
    assert.deepEqual(g.shapes!.map((s) => [s.kind, s.symbol, s.id, s.rotation]), Array.from({ length: 12 }, (_, i) => ['use', 'petal', `petal${i}`, 30 * i]));
  }
  const heart = canvas(page).scene.find((s) => s.id === 'heart')!;
  assert.equal(heart.kind, 'group');
  assert.equal(heart.shapes![0]!.kind, 'circle');

  // The petal is one curved path from the middle to its tip and back.
  const [base, tip] = outline(page);
  assert.deepEqual([base!.x, base!.y, tip!.x, tip!.y], [0, 0, 0, -1]);
  assert.ok(tip!.c1x !== undefined && base!.c1x !== undefined, 'both sides are curves');

  // The controls show the settings, the palette as color dots.
  assert.deepEqual(['Petals', 'Rings', 'Turn'].map((l) => page.get(slider(l)).props['value']), [12, 3, 15]);
  const shape = page.get(SHAPE);
  assert.equal(shape.props['value'], 0.5);
  assert.deepEqual((shape.props['options'] as { label: string }[]).map((o) => o.label), ['Round', 'Rounded', 'Almond', 'Pointed', 'Sharp'], 'the shape of a petal is picked by its name, not a number');
  const palette = page.get(PALETTE);
  assert.equal(palette.props['value'], 'dusk');
  assert.deepEqual((palette.props['options'] as { label: string; swatch: string }[]).map((o) => `${o.label} ${o.swatch}`), ['Dusk category7', 'Lagoon category3', 'Ember danger', 'Meadow success', 'Harvest warning']);
});

test('more petals: every ring holds as many, evenly round, and the petals there were keep their names so they glide to their new places', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  await move(page, 'Petals', 18);
  for (const g of rings(page)) assert.deepEqual(g.shapes!.map((s) => [s.id, s.rotation]), Array.from({ length: 18 }, (_, i) => [`petal${i}`, 20 * i]));
  assert.match(canvas(page).summary, /^18 petals in 3 rings,/);
  // Narrower petals for more of them, so a ring stays closed.
  const at18 = outline(page)[1]!.c1x!;
  await move(page, 'Petals', 5);
  assert.ok(outline(page)[1]!.c1x! > at18, 'five petals are wider than eighteen');
  for (const g of rings(page)) assert.deepEqual(g.shapes!.map((s) => s.rotation), [0, 72, 144, 216, 288]);
});

test('more rings: the rings there were keep their names and grow toward the outer one, and the new ones lie inside them', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  const before = rings(page);
  await move(page, 'Rings', 5);
  const after = rings(page);
  assert.deepEqual(after.map((g) => g.id), ['ring0', 'ring1', 'ring2', 'ring3', 'ring4']);
  assert.ok(Math.abs(after[0]!.scale! - before[0]!.scale!) < 1e-9, 'the outer ring keeps its size');
  assert.ok(after[2]!.scale! > before[2]!.scale!, 'an inner ring grows outward to make room inside it');
  for (let k = 1; k < after.length; k++) assert.ok(after[k]!.scale! < after[k - 1]!.scale!, `ring ${k} lies inside ring ${k - 1}`);
  assert.deepEqual(after.map((g) => g.shapes![0]!.color), ['category7', 'category5', 'category8', 'category7', 'category5'], 'the colors go round again');
  assert.deepEqual(after.map((g) => g.rotation), [0, 15, 30, 45, 60]);
  await move(page, 'Rings', 1);
  assert.equal(rings(page).length, 1);
  assert.equal(canvas(page).summary, '12 petals in 1 ring, almond, in the palette Dusk', 'one ring is turned against nothing');
});

test('the petal\'s shape, picked by name: a round petal meets its tip across, a sharp one steeply, and the words follow', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  const words: string[] = [];
  const slopes: number[] = [];
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    assert.deepEqual(await page.input(SHAPE, v), { ok: true });
    const tip = outline(page)[1]!;
    // How steeply the curve arrives at the tip: the height of its last control point under the tip over its distance from the middle line.
    slopes.push((tip.c2y! - tip.y) / tip.c2x!);
    words.push(/, (\w+), turned/.exec(canvas(page).summary)![1]!);
    assert.equal((page.get(SHAPE).props['options'] as { value: number; label: string }[]).find((o) => o.value === page.get(SHAPE).props['value'])!.label.toLowerCase(), words.at(-1), 'the list shows the word the summary says');
  }
  assert.deepEqual(words, ['round', 'rounded', 'almond', 'pointed', 'sharp']);
  assert.equal(slopes[0], 0, 'a round petal arrives at its tip going straight across');
  for (let i = 1; i < slopes.length; i++) assert.ok(slopes[i]! > slopes[i - 1]!, 'each step is more pointed than the one before');
});

test('the turn: each ring is turned that far against the one outside it, the middle with the innermost', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  await move(page, 'Turn', 40);
  assert.deepEqual(rings(page).map((g) => g.rotation), [0, 40, 80]);
  assert.match(canvas(page).summary, /, turned 40 degrees,/);
  await move(page, 'Turn', 0);
  assert.deepEqual(rings(page).map((g) => g.rotation), [0, 0, 0]);
  assert.match(canvas(page).summary, /, not turned,/);
});

test('a palette is picked from the color dots, and every ring and the middle take its colors', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  assert.deepEqual(await page.input(PALETTE, 'meadow'), { ok: true });
  assert.deepEqual(rings(page).map((g) => g.shapes![0]!.color), ['success', 'category6', 'category4']);
  const heart = canvas(page).scene.find((s) => s.id === 'heart')!.shapes![0] as unknown as { fill: { stops: unknown[] } };
  assert.equal(heart.fill.stops[0], 'category2');
  assert.match(canvas(page).summary, /in the palette Meadow$/);
});

test('settings outside the controls\' range are refused and change nothing', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  for (const [label, value] of [['Petals', 25], ['Petals', 4], ['Rings', 6], ['Rings', 0], ['Petal', 0.3], ['Turn', 50], ['Turn', 12]] as const) {
    const r = await page.event(label === 'Petal' ? SHAPE : slider(label), 'change', { value });
    assert.equal(r.ok, false, `${label} ${value} is refused`);
  }
  assert.equal(canvas(page).summary, '12 petals in 3 rings, almond, turned 15 degrees, in the palette Dusk');
});

test('Surprise me goes through its chosen patterns in turn and round again; Start again goes back to the opening', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  assert.ok(SURPRISES.length >= 5, 'a handful of chosen patterns');
  const seen: string[] = [];
  for (const want of [...SURPRISES, SURPRISES[0]!]) {
    await press(page, 'Surprise me');
    assert.deepEqual(['Petals', 'Rings', 'Turn'].map((l) => page.get(slider(l)).props['value']), [want.petals, want.rings, want.turn]);
    assert.equal(page.get(SHAPE).props['value'], want.point);
    assert.equal(page.get(PALETTE).props['value'], want.palette);
    assert.equal(rings(page).length, want.rings);
    seen.push(canvas(page).summary);
  }
  assert.equal(new Set(seen).size, SURPRISES.length, 'every chosen pattern is another picture');
  assert.equal(seen.at(-1), seen[0], 'after the last comes the first again');
  await press(page, 'Start again');
  assert.equal(canvas(page).summary, '12 petals in 3 rings, almond, turned 15 degrees, in the palette Dusk');
  await press(page, 'Surprise me');
  assert.equal(canvas(page).summary, seen[0], 'and Surprise me starts from its first again');
});

test('the last pattern is kept when the app is opened again', async (t) => {
  const app = await start(t, { example: 'rosette' });
  await move(app.page, 'Petals', 9);
  await move(app.page, 'Turn', 25);
  assert.deepEqual(await app.page.input(PALETTE, 'ember'), { ok: true });
  await press(app.page, 'Surprise me');
  await move(app.page, 'Rings', 2);
  const kept = canvas(app.page).summary;
  const later = await app.restart();
  assert.equal(canvas(later.page).summary, kept);
  await press(later.page, 'Surprise me');
  assert.equal(later.page.get(slider('Petals')).props['value'], SURPRISES[1]!.petals, 'Surprise me goes on where it was');
});

test('the largest rosette, 24 petals in 5 rings, stays a small scene: about four hundred shapes drawn and a few kilobytes sent', async (t) => {
  const app = await start(t, { example: 'rosette' });
  const page = app.page;
  await move(page, 'Petals', 24);
  await move(page, 'Rings', 5);
  const c = canvas(page);
  const count = drawn(c.scene, c.symbols);
  const bytes = Buffer.byteLength(JSON.stringify(c.scene)) + Buffer.byteLength(JSON.stringify(c.symbols));
  t.diagnostic(`largest scene: ${count} shapes drawn, ${c.scene.length} at the top, ${bytes} bytes of scene and symbols`);
  assert.equal(count, 415, 'five rings of 24 placed petals of two shapes each, and the middle');
  assert.ok(count < 5000 / 10, 'a tenth of what a canvas draws at most');
  assert.ok(bytes < 20_000, `the scene and symbols are ${bytes} bytes`);
});
