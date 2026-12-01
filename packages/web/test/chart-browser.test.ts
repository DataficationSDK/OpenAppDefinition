/**
 * The component gallery's Charts page in a real browser, as a person uses
 * it: a press of a bar shows the words of the pick and outlines the bar, and
 * the button at the end of the first chart's title takes both away; a press
 * of the outlined bar again, Escape, and a press in another chart each leave
 * at most one value outlined on the page, matching the words above the
 * charts; a press of empty space changes nothing; and the place of the keys
 * is ringed apart from the outline only while the keyboard is in a plot.
 * What is drawn is read from the page and what is said from the browser's
 * accessibility tree. Runs only when OAD_CHROME holds the path of a Chrome
 * binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './helpers.ts';
import { MovePage, SKIP } from './move-harness.ts';
import type { Box } from './move-harness.ts';

const GALLERY = JSON.parse(readFileSync(join(repo, 'examples', 'component-gallery', 'component-gallery.oad.json'), 'utf8')) as unknown;
const INTRO = 'core:chart draws all seven of these from lists of records.';

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/chart-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

/** The figure of a chart by its label, as a selector the page reads. */
const figure = (label: string): string => `Array.from(window.__qa('figure.oad-c-chart')).find((f) => f.querySelector('.oad-c-chart-plot')?.getAttribute('aria-label') === ${JSON.stringify(label)} || f.querySelector('figcaption')?.textContent?.startsWith(${JSON.stringify(label)}))`;

/** A mark of a chart: the value of record `i` in series `s`. */
const mark = (label: string, i: number, s: number): string => `${figure(label)}.querySelector('.oad-c-mark[data-index="${i}"][data-series="${s}"]')`;

/** What the page draws of the two marks: each outline and ring that is shown, with its place, its line and its colour. */
interface Drawn {
  kind: 'selected' | 'keys';
  box: Box;
  dash: string;
  stroke: string;
  width: string;
}
const drawn = (): Promise<Drawn[]> =>
  page.eval<Drawn[]>(`window.__qa('.oad-c-ring').flatMap((r) => {
    const cs = getComputedStyle(r);
    const box = window.__box(r);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.stroke === 'none' || Number(cs.strokeWidth) <= 0 || box.width === 0) return [];
    return [{ kind: r.classList.contains('oad-c-ring--keys') ? 'keys' : 'selected', box, dash: cs.strokeDasharray, stroke: cs.stroke, width: cs.strokeWidth }];
  })`);

/** The words above the charts. */
const words = (): Promise<string> => page.eval<string>(`window.__qa('.oad-c-text, p, span').map((e) => e.textContent ?? '').find((t) => t.startsWith('You picked') || t.startsWith(${JSON.stringify(INTRO)})) ?? ''`);

/** Every name the accessibility tree gives that says a value is selected, each once (a mark's name, its title and the live region say the same). */
const saidSelected = async (): Promise<string[]> => [...new Set((await page.spoken()).filter((n) => /, selected\b/.test(n)))];

async function pressAt(expression: string, fx = 0.5, fy = 0.5): Promise<void> {
  await page.eval(`${expression}.scrollIntoView({ block: 'center' })`);
  await page.settle();
  const b = await page.box(expression);
  const at = MovePage.at(b, fx, fy);
  await page.mouse('move', at);
  await page.mouse('down', at);
  await page.mouse('up', at);
  await page.settle(80);
}

async function until(what: string, test: () => Promise<boolean>): Promise<void> {
  await page.until(what, async () => ((await test()) ? true : null), 10_000);
}

test('the reported case: a pressed bar is outlined and said, and Forget what was picked takes away the words and the outline', { skip: SKIP }, async () => {
  await page.size(1280, 900);
  await page.open({ definition: GALLERY, mode: 'light', section: 'charts' });
  assert.equal(await words(), `${INTRO} Press a bar, a point or a slice. The first chart has an action of its own at the end of its header.`);
  assert.deepEqual(await drawn(), []);
  await pressAt(mark('Sales by quarter and region', 1, 1));
  await until('the words of the pick', async () => (await words()).startsWith('You picked Q2, south: '));
  const outlined = await drawn();
  assert.equal(outlined.length, 1, 'one value is outlined on the page');
  assert.equal(outlined[0]!.kind, 'selected');
  const bar = await page.box(mark('Sales by quarter and region', 1, 1));
  assert.ok(Math.abs(outlined[0]!.box.left - bar.left) < 3 && Math.abs(outlined[0]!.box.bottom - bar.bottom) < 3, 'the outline is on the bar pressed');
  assert.deepEqual(await saidSelected(), ['Q2, South: $29,000.00, selected']);
  // The button at the end of the first chart's title.
  await pressAt(`${figure('Sales by quarter and region')}.querySelector('button[aria-label="Forget what was picked"], button[title="Forget what was picked"]') ?? Array.from(${figure('Sales by quarter and region')}.querySelectorAll('button')).find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').includes('Forget what was picked'))`);
  await until('the introduction again', async () => (await words()).startsWith(INTRO));
  assert.deepEqual(await drawn(), [], 'no value of the page is outlined');
  assert.deepEqual(await saidSelected(), [], 'nothing is said to be selected');
  assert.equal(await page.eval<number>(`window.__qa('td[data-selected], [data-selected="true"], .oad-c-mark[data-selected]').length`), 0);
});

test('pressing the outlined bar again, Escape and a press in another chart leave at most one value outlined, matching the words; empty space changes nothing', { skip: SKIP }, async () => {
  await page.size(1280, 900);
  await page.open({ definition: GALLERY, mode: 'light', section: 'charts' });
  const first = mark('Sales by quarter and region', 2, 0);
  await pressAt(first);
  await until('the pick', async () => (await words()).startsWith('You picked Q3, north'));
  assert.equal((await drawn()).length, 1);
  // Again: cleared.
  await pressAt(first);
  await until('the introduction', async () => (await words()).startsWith(INTRO));
  assert.deepEqual(await drawn(), []);
  // A press in another chart moves the one outline there.
  await pressAt(first);
  await until('the pick', async () => (await words()).startsWith('You picked Q3, north'));
  await pressAt(mark("The year's sales by region", 2, 0));
  await until('the slice picked', async () => (await words()).startsWith('You picked Online'));
  const one = await drawn();
  assert.equal(one.length, 1, 'one value is outlined on the page');
  const slice = await page.box(mark("The year's sales by region", 2, 0));
  assert.ok(one[0]!.box.left >= slice.left - 3 && one[0]!.box.right <= slice.right + 3, 'the outline is on the slice');
  assert.equal((await saidSelected()).length, 1);
  // Empty space in the pie's plot changes nothing.
  await pressAt(`${figure("The year's sales by region")}.querySelector('.oad-c-chart-plot')`, 0.02, 0.02);
  assert.ok((await words()).startsWith('You picked Online'));
  assert.equal((await drawn()).length, 1);
  // Escape, with the keyboard in the plot that was pressed.
  await page.key('Escape');
  await until('the introduction after Escape', async () => (await words()).startsWith(INTRO));
  assert.deepEqual(await drawn(), []);
  assert.deepEqual(await saidSelected(), []);
});

test('the place of the keys is ringed apart from the outline only while the keyboard is in the plot, and nothing of it is left after a press', { skip: SKIP }, async () => {
  await page.size(1280, 900);
  await page.open({ definition: GALLERY, mode: 'light', section: 'charts' });
  const pressed = mark('Sales by quarter and region', 3, 2);
  await pressAt(pressed);
  await until('the pick', async () => (await words()).startsWith('You picked Q4, online'));
  assert.deepEqual((await drawn()).map((d) => d.kind), ['selected'], 'after a press with the mouse only the outline is drawn');
  await page.key('Home');
  await page.settle(60);
  const both = await drawn();
  assert.deepEqual(both.map((d) => d.kind).sort(), ['keys', 'selected'], 'both marks, on different values');
  const keys = both.find((d) => d.kind === 'keys')!;
  const sel = both.find((d) => d.kind === 'selected')!;
  assert.notEqual(keys.dash, sel.dash, 'one is dashed, the other solid');
  assert.notEqual(keys.stroke, sel.stroke, 'they differ in colour');
  assert.ok(keys.box.right < sel.box.left, 'the keys are on the first value, the outline on the last pressed');
  // A press with the mouse: the ring of the keys goes, the outline stays.
  await pressAt(`${figure('Sales by quarter and region')}.querySelector('.oad-c-chart-plot')`, 0.02, 0.02);
  assert.deepEqual((await drawn()).map((d) => d.kind), ['selected']);
});
