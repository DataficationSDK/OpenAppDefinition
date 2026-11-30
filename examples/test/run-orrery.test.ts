/**
 * Orrery, driven end to end through the reference host: it opens on today's
 * sky, playing, and asks for nothing; a manual clock moves time on a second
 * at a time, and each second the model moves by the chosen speed; it pauses
 * and plays again by its button and by Space; a long gap moves it on by at
 * most a little more than one step; the speed slider makes a step longer,
 * yet never so long that a planet's glide would take the wrong way round;
 * Today sets it back; a planet is picked on the canvas, by the arrow keys and
 * from the list, and its card shows its facts; Escape and Close put it away.
 *
 * Each planet is a group turned round the Sun by its rotation, so the test
 * reads where a planet is from the rotation of the group named after it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exampleDefinition, start } from './drive.ts';
import type { Driven, Page } from './drive.ts';

/** The 29th of November 2026: the model starts 9829 days after the start of 2000. */
const START = '2026-11-29T12:00:00Z';

interface Planet {
  id: string;
  name: string;
  start: number;
  rate: number;
  year: string;
  day: string;
  width: string;
  moons: string;
  note: string;
}

const FILE = exampleDefinition('orrery');
const DEFINITION = JSON.parse(readFileSync(FILE, 'utf8')) as {
  state: { planets: { derive: string } };
  surfaces: { visual: { views: { model: { body: unknown } } } };
};

/** The planets as the definition lists them, read from its literal list. */
const PLANETS: Planet[] = [...DEFINITION.state.planets.derive.matchAll(/\{id: '([a-z]+)', name: '([A-Za-z]+)'.*?start: ([\d.]+), rate: ([\d.]+), year: '([^']+)', day: '([^']+)', width: '([^']+)', moons: '([^']+)', note: '([^']+)'\}/g)].map((m) => ({
  id: m[1]!,
  name: m[2]!,
  start: Number(m[3]),
  rate: Number(m[4]),
  year: m[5]!,
  day: m[6]!,
  width: m[7]!,
  moons: m[8]!,
  note: m[9]!,
}));
const IDS = PLANETS.map((p) => p.id);

interface Shape {
  kind: string;
  id?: string;
  x?: number;
  y?: number;
  size?: number;
  scale?: number;
  radius?: number;
  rotation?: number;
  shapes?: Shape[];
  text?: string;
}

/** The shapes of the scene, with those of the group that scales the model to the canvas's height taken out of it. */
function scene(page: Page): Shape[] {
  const top = page.get('model').props['scene'] as unknown as Shape[];
  return top.flatMap((s) => (s.kind === 'group' && s.id === undefined ? s.shapes! : [s]));
}

/** Where a planet is round the Sun, in degrees counterclockwise from the right, as its group is turned. */
function longitude(page: Page, id: string): number {
  const g = scene(page).find((s) => s.kind === 'group' && s.id === id);
  assert.ok(g !== undefined, `the group of ${id}`);
  return (((-(g.rotation ?? 0)) % 360) + 360) % 360;
}

/** How far a planet went round from one longitude to another, counterclockwise, from 0 to 360. */
function turned(from: number, to: number): number {
  return (((to - from) % 360) + 360) % 360;
}

const FACTS = ['A year', 'A day, sunrise to sunrise', 'Width', 'Moons'];

/** The date the model shows, drawn in its top right corner: the model's clock. */
function shows(page: Page): string {
  const found = scene(page).filter((s) => s.kind === 'text' && s.id === 'date');
  assert.equal(found.length, 1, 'one date on the model');
  return found[0]!.text!;
}

const summary = (p: Page): string => String(p.get('model').props['summary']);
const ahead = (p: Page): unknown => p.get({ control: 'stat', where: (n) => n.props['label'] === 'Days from today' }).props['value'];
const button = (label: string): { control: string; where: (n: { props: Record<string, unknown> }) => boolean } => ({ control: 'button', where: (n) => n.props['label'] === label });

/** The card of the picked planet: its title, and its stats and note in order, or null when none is open. */
function card(page: Page): { title: string; facts: string[] } | null {
  const g = page.find({ control: 'group' });
  if (g === undefined) return null;
  const facts = page.findAll({ control: 'stat' }).filter((n) => FACTS.includes(String(n.props['label']))).map((n) => `${String(n.props['label'])}: ${String(n.props['value'])}`);
  const note = page.findAll({ control: 'text' }).map((n) => String(n.props['value'])).find((v) => !v.startsWith('Days and years'));
  return { title: `${String(g.props['title'])}, ${String(g.props['description'])}`, facts: [...facts, String(note)] };
}

/** Moves the clock on a second at a time, waiting each time for the model to move. */
async function seconds(app: Driven, page: Page, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const before = longitude(page, 'mercury');
    app.advance(1000);
    await page.waitFor((p) => longitude(p, 'mercury') !== before, `the step after ${i} seconds`, 30_000);
  }
}

async function key(page: Page, k: string): Promise<void> {
  assert.deepEqual(await page.event('model', 'key', { key: k, phase: 'down', repeat: false }), { ok: true });
}

async function pressOn(page: Page, target: string | null): Promise<void> {
  assert.deepEqual(await page.event('model', 'pointer', { phase: 'down', x: 0.5, y: 0.5, target }), { ok: true });
}

test('the definition checks clean, warnings included', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const run = spawnSync(process.execPath, [join(root, 'packages/cli/bin/oad.js'), 'validate', FILE, '--json'], { encoding: 'utf8' });
  const out = JSON.parse(run.stdout) as { ok: boolean; files: { errors: number; warnings: number; diagnostics: unknown[] }[] };
  assert.equal(out.ok, true);
  assert.deepEqual(out.files.map((f) => [f.errors, f.warnings, f.diagnostics]), [[0, 0, []]]);
  // A planet is a plain disc of its color with a clean edge, the same in a light and a dark sky.
  const body = DEFINITION.surfaces.visual.views.model.body as { children: { props: { symbols?: Record<string, { kind: string; fill: unknown }[]> } }[] };
  assert.deepEqual(body.children[0]!.props.symbols!['planet']!.map((s) => [s.kind, s.fill]), [['circle', 'given']]);
});

test('the eight planets keep their true pace against each other', () => {
  assert.deepEqual(IDS, ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune']);
  // Each one's time round the Sun, in Earth days.
  const periods = [87.97, 224.7, 365.26, 686.98, 4332.6, 10759, 30687, 60190];
  PLANETS.forEach((p, i) => assert.ok(Math.abs(360 / p.rate / periods[i]! - 1) < 0.002, `${p.name} goes round in ${360 / p.rate} days`));
  // While the Earth goes round once, Mercury goes round a little more than four times.
  const mercury = PLANETS[0]!.rate / PLANETS[2]!.rate;
  assert.ok(mercury > 4.1 && mercury < 4.2);
});

test('it opens on today, playing, asking for nothing, with the Earth where it is at the end of November', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.equal(shows(page), 'Nov 29, 2026');
  assert.equal(page.findAll({ control: 'stat' }).length, 1, 'the date is said once on the page: under the model stands only how far it is from today');
  assert.equal(ahead(page), 'Today');
  assert.equal(summary(page), 'The planets are going round the Sun at 7 days a second. Press a planet, or use the arrow keys, to read about it.');
  // Late in November the Sun is seen at about 248 degrees, so the Earth is at about 68 seen from the Sun.
  assert.ok(Math.abs(longitude(page, 'earth') - 68) < 3, `the Earth at ${longitude(page, 'earth')}`);
  for (const p of PLANETS) assert.ok(Math.abs(turned(longitude(page, p.id), (p.start + p.rate * 9829) % 360)) < 1e-6 || Math.abs(turned(longitude(page, p.id), (p.start + p.rate * 9829) % 360) - 360) < 1e-6, p.id);
  assert.ok(page.find(button('Pause')) !== undefined && page.find(button('Play')) === undefined);
  assert.equal(page.find({ control: 'group' }), undefined, 'no card is open');
  assert.ok(page.shows("Days and years are Earth's. Sizes and distances are not to scale; the pace of each planet is."));
  // The canvas glides each planet a little longer than the rule's second, so that a step that arrives late never leaves a planet standing.
  assert.deepEqual(page.get('model').props['motion'], { over: 'PT1.2S', ease: 'linear' });
});

/**
 * The model opens on `env.today` and Today sets it back there: the date in the zone the host gives the app (the
 * reference host takes the zone of the machine it runs on), whatever the date in UTC.
 */
function onTheirOwnDay(zone: string, clock: string, date: { short: string; long: string; later: string }, words: string): void {
  test(`today is the day on the person's own calendar: ${words}`, async (t) => {
    process.env.TZ = zone;
    t.after(() => {
      process.env.TZ = 'UTC';
    });
    const app = await start(t, { example: 'orrery', clock });
    const page = app.page;
    assert.equal(shows(page), date.short);
    assert.equal(ahead(page), 'Today');
    assert.deepEqual(await page.press(button('Pause')), { ok: true });
    assert.match(summary(page), new RegExp(`^Paused on ${date.long}\\. `));
    assert.deepEqual(await page.press(button('Play')), { ok: true });
    await seconds(app, page, 1);
    assert.equal(shows(page), date.later);
    assert.deepEqual(await page.press(button('Today')), { ok: true });
    assert.deepEqual(await page.press(button('Pause')), { ok: true });
    assert.equal(shows(page), date.short);
    assert.match(summary(page), new RegExp(`^Paused on ${date.long}\\. `), "Today puts the model on the person's day, not on the date in UTC");
  });
}

// 02:22 UTC on the 30th is 21:22 on the 29th in New York.
onTheirOwnDay('America/New_York', '2026-11-30T02:22:00Z', { short: 'Nov 29, 2026', long: 'November 29, 2026', later: 'Dec 6, 2026' }, 'just after midnight UTC, west of it, it is still the day before');
// 20:30 UTC on the 29th is 05:30 on the 30th in Tokyo.
onTheirOwnDay('Asia/Tokyo', '2026-11-29T20:30:00Z', { short: 'Nov 30, 2026', long: 'November 30, 2026', later: 'Dec 7, 2026' }, 'in the evening UTC, east of it, it is already the next day');

test('each second the model moves on by the speed, the date and the count follow, and a pause stops it, by its button and by Space', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  const earth = longitude(page, 'earth');
  await seconds(app, page, 1);
  assert.equal(ahead(page), '+7');
  assert.equal(shows(page), 'Dec 6, 2026');
  assert.ok(Math.abs(turned(earth, longitude(page, 'earth')) - 7 * PLANETS[2]!.rate) < 1e-6, 'the Earth went round 7 days');
  await seconds(app, page, 4);
  assert.equal(ahead(page), '+35');

  assert.deepEqual(await page.press(button('Pause')), { ok: true });
  assert.match(summary(page), /^Paused on January 3, 2027\. /, 'paused, the words say the date');
  const paused = longitude(page, 'mercury');
  app.advance(5000);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(longitude(page, 'mercury'), paused, 'nothing moves while paused');
  assert.equal(ahead(page), '+35');

  // Playing again goes on from where it stood, not from when it was paused.
  assert.deepEqual(await page.press(button('Play')), { ok: true });
  await seconds(app, page, 1);
  assert.equal(ahead(page), '+42');

  await key(page, 'Space');
  assert.match(summary(page), /^Paused on [A-Z][a-z]+ \d+, \d{4}\. /);
  await key(page, 'Space');
  assert.match(summary(page), /^The planets are going round/);
  await seconds(app, page, 1);
  assert.equal(ahead(page), '+49');

  const records = await app.audit();
  const fired = records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === 'step' && r.data?.['phase'] === 'fire').reduce((n, r) => n + (r.count ?? 1), 0);
  assert.equal(fired, 7, 'one step a second while playing, none while paused');
});

test('a long gap moves the model by at most a little more than one step', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  await seconds(app, page, 1);
  assert.equal(ahead(page), '+7');
  const before = longitude(page, 'mercury');
  app.advance(60_000);
  await page.waitFor((p) => longitude(p, 'mercury') !== before, 'the step after the gap', 30_000);
  // 1.1 seconds at 7 days a second.
  assert.equal(ahead(page), '+14');
  assert.ok(Math.abs(turned(before, longitude(page, 'mercury')) - 7.7 * PLANETS[0]!.rate) < 1e-6);
});

test('the speed slider makes each step longer, and at its fastest Mercury still turns less than half a circle a step', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  const slider = page.get({ control: 'slider' });
  assert.deepEqual([slider.props['label'], slider.props['min'], slider.props['max'], slider.props['value']], ['Days a second', 1, 30, 7]);
  assert.deepEqual(await page.input({ control: 'slider' }, 30), { ok: true });
  assert.equal(page.get({ control: 'slider' }).props['value'], 30);
  assert.match(summary(page), /at 30 days a second\./);
  const mercury = longitude(page, 'mercury');
  await seconds(app, page, 1);
  assert.equal(ahead(page), '+30');
  assert.ok(Math.abs(turned(mercury, longitude(page, 'mercury')) - 30 * PLANETS[0]!.rate) < 1e-6);
  // A late step is held to 1.1 seconds: 33 days, Mercury's longest step, which still glides the right way round with the glide's lag.
  const late = longitude(page, 'mercury');
  app.advance(5000);
  await page.waitFor((p) => longitude(p, 'mercury') !== late, 'the late step', 30_000);
  const step = turned(late, longitude(page, 'mercury'));
  assert.ok(Math.abs(step - 33 * PLANETS[0]!.rate) < 1e-6 && step * 1.2 < 180, `Mercury turned ${step} degrees`);

  assert.deepEqual(await page.input({ control: 'slider' }, 1), { ok: true });
  assert.match(summary(page), /at 1 day a second\./);
  const refused = await page.input({ control: 'slider' }, 31);
  assert.equal(refused.ok, false, 'no faster than 30 days a second');
  assert.equal(page.get({ control: 'slider' }).props['value'], 1);
});

test('Today puts the planets back where they are today', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  const today = Object.fromEntries(IDS.map((id) => [id, longitude(page, id)]));
  assert.deepEqual(await page.input({ control: 'slider' }, 30), { ok: true });
  await seconds(app, page, 3);
  assert.equal(ahead(page), '+90');
  assert.equal(shows(page), 'Feb 27, 2027');
  assert.deepEqual(await page.press(button('Today')), { ok: true });
  assert.equal(ahead(page), 'Today');
  for (const id of IDS) assert.ok(Math.abs(longitude(page, id) - today[id]!) < 1e-6, id);
  await seconds(app, page, 1);
  assert.equal(ahead(page), '+30', 'it keeps playing from today');
});

test('a planet is picked on the canvas, its card shows its facts, and Escape and Close put it away', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  await pressOn(page, 'mars');
  assert.deepEqual(card(page), {
    title: 'Mars, The fourth planet from the Sun',
    facts: ['A year: 687 days', 'A day, sunrise to sunrise: 24 h 40 min', 'Width: 6,800 km', 'Moons: Two', 'Its red color comes from rusty iron in its dust.'],
  });
  assert.equal(summary(page), 'The planets are going round the Sun at 7 days a second. Mars is picked; its card is under the model.');
  // The picked planet's name stands in the top left corner, outside every orbit, so it never lies over a planet,
  // Saturn's ring or the Sun, wherever they stand. Positions are fractions of the canvas, sizes of its width.
  const names = scene(page).filter((s) => s.kind === 'text' && s.id !== 'date');
  assert.deepEqual(names.map((s) => [s.id, s.text]), [['name', 'Mars']], 'only the picked planet is named');
  const top = page.get('model').props['scene'] as unknown as Shape[];
  const model = top.find((s) => s.kind === 'group' && s.id === undefined)!;
  const aspect = Number(page.get('model').props['aspect']);
  const name = names[0]!;
  // The box of the name, generously wide (0.62 of its size for each letter), and the dot before it, in widths.
  const box = { left: 0, right: name.x! + 0.62 * name.size! * name.text!.length, top: 0, bottom: name.y! / aspect + name.size! / 2 };
  const sun = { x: model.x!, y: model.y! / aspect };
  const near = Math.hypot(Math.max(0, sun.x - box.right), Math.max(0, sun.y - box.bottom));
  const reach = (Math.max(...scene(page).filter((s) => s.kind === 'arc').map((s) => s.radius!)) + 0.044) * model.scale!;
  assert.ok(near > reach, `the name is ${near.toFixed(3)} from the Sun, and the planets and their halos reach ${reach.toFixed(3)}`);
  // The date stands as clear in the top right corner. Its widest form, such as May 30, 2027, is about half its size
  // for each character; 0.55 leaves room to spare.
  const date = scene(page).find((s) => s.id === 'date')!;
  const left = date.x! - 0.55 * date.size! * 'May 30, 2027'.length;
  const nearDate = Math.hypot(Math.max(0, left - sun.x), Math.max(0, sun.y - (date.y! / aspect + date.size! / 2)));
  assert.ok(nearDate > reach, `the date is ${nearDate.toFixed(3)} from the Sun`);
  assert.equal(page.get({ control: 'choice' }).props['value'], 'mars');

  // A press on the Sun or on empty sky leaves the card as it is.
  await pressOn(page, 'sun');
  await pressOn(page, null);
  assert.equal(card(page)?.title, 'Mars, The fourth planet from the Sun');

  await key(page, 'Escape');
  assert.equal(card(page), null);
  assert.match(summary(page), /Press a planet/);

  // The pointer finds a planet where the scene puts it; while it glides there, a press on it as drawn lands on its orbit.
  await pressOn(page, 'venusOrbit');
  assert.equal(card(page)?.title, 'Venus, The second planet from the Sun');
  const orbits = scene(page).filter((s) => s.kind === 'arc').map((s) => s.id);
  assert.deepEqual(orbits, IDS.map((id) => `${id}Orbit`));

  await pressOn(page, 'saturn');
  assert.deepEqual(card(page)?.facts, ['A year: 29½ years', 'A day, sunrise to sunrise: 10½ hours', 'Width: 120,500 km', 'Moons: Over 200', 'Less dense than water: in an ocean big enough, it would float.']);
  assert.deepEqual(await page.press(button('Close')), { ok: true });
  assert.equal(card(page), null);
});

test('the arrow keys go from planet to planet, and the list picks one too', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  const picked = (): string | undefined => card(page)?.title.split(',')[0];
  await key(page, 'ArrowRight');
  assert.equal(picked(), 'Mercury');
  await key(page, 'ArrowDown');
  await key(page, 'ArrowRight');
  assert.equal(picked(), 'Earth');
  await key(page, 'ArrowLeft');
  assert.equal(picked(), 'Venus');
  await key(page, 'ArrowUp');
  await key(page, 'ArrowUp');
  assert.equal(picked(), 'Neptune', 'from the first back round to the last');
  await key(page, 'ArrowRight');
  assert.equal(picked(), 'Mercury', 'and from the last on to the first');
  await key(page, 'Escape');
  await key(page, 'ArrowLeft');
  assert.equal(picked(), 'Neptune', 'with none picked, back starts from the last');

  const list = page.get({ control: 'choice' });
  assert.equal(list.props['label'], 'Read about a planet');
  assert.deepEqual((list.props['options'] as { label: string }[]).map((o) => o.label), PLANETS.map((p) => p.name));
  assert.deepEqual(await page.input({ control: 'choice' }, 'jupiter'), { ok: true });
  assert.deepEqual(card(page), {
    title: 'Jupiter, The fifth planet from the Sun',
    facts: ['A year: 12 years', 'A day, sunrise to sunrise: 10 hours', 'Width: 143,000 km', 'Moons: Over 90', 'More than twice as massive as all the other planets together.'],
  });
});

test('every planet has a card of four facts and a line', async (t) => {
  const app = await start(t, { example: 'orrery', clock: START });
  const page = app.page;
  for (const p of PLANETS) {
    await pressOn(page, p.id);
    assert.deepEqual(card(page)?.facts, [`A year: ${p.year}`, `A day, sunrise to sunrise: ${p.day}`, `Width: ${p.width}`, `Moons: ${p.moons}`, p.note], p.name);
    // Each figure is short enough to stand on one line in half the width of a phone.
    for (const figure of [p.year, p.day, p.width, p.moons]) assert.ok(figure.length <= 11, `${p.name}: ${figure}`);
  }
  assert.deepEqual(card(page)?.title, 'Neptune, The eighth planet from the Sun');
  assert.deepEqual(
    PLANETS.map((p) => p.moons),
    ['None', 'None', 'One', 'Two', 'Over 90', 'Over 200', 'Over 25', 'Over 15'],
    'a count that grows as moons are found is said as over',
  );
});
