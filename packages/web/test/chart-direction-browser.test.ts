/**
 * Charts in an app read from right to left, in a real browser: the gallery's
 * Charts page with Arabic names (every kind of chart, a value axis title, a
 * goal, turned category names and a horizontal ranking) draws each text and
 * each mark of every plot at the same place with `dir="rtl"` on the app's
 * region as without it; each text drawn in a plot that holds Arabic is
 * isolated, so it reads in its own order without moving its anchor; the tip
 * of a value keeps each app text and each number in one piece in an app read
 * from right to left, stays the words of the value's name in one read from
 * left to right, and stands at the same place in both; and in a scatter the
 * arrow keys move across the plot the way they point, whatever the order of
 * the records. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './helpers.ts';
import { MovePage, SKIP } from './move-harness.ts';
import type { Box } from './move-harness.ts';

const FSI = '\u2068';
const PDI = '\u2069';

type Json = Record<string, unknown>;
const GALLERY = JSON.parse(readFileSync(join(repo, 'examples', 'component-gallery', 'component-gallery.oad.json'), 'utf8')) as Json;

/** The gallery with the names its charts draw in Arabic, and the records of the scatter out of the order they stand in across the plot. */
function arabicCharts(): Json {
  const d = structuredClone(GALLERY) as { state: Record<string, { initial: Json[] }>; surfaces: { visual: { views: Record<string, unknown> } } };
  const quarters = ['الربع 1', 'الربع 2', 'الربع 3', 'الربع 4'];
  d.state['sales']!.initial.forEach((q, i) => (q['quarter'] = quarters[i]));
  const months = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب'];
  d.state['traffic']!.initial.forEach((m, i) => (m['month'] = months[i]));
  const study = d.state['study']!.initial;
  d.state['study']!.initial = [study[5]!, study[0]!, study[9]!, study[2]!, study[7]!, study[1]!, study[10]!, study[4]!, study[3]!, study[8]!, study[6]!];
  const names: Record<string, string> = { North: 'الشمال', South: 'الجنوب', Online: 'عبر الإنترنت', Web: 'الويب', Mobile: 'الجوال', Score: 'الدرجة', Hours: 'الساعات' };
  const teams = ['التدريب وإعداد العملاء الجدد', 'المستودع والتوصيل', 'الحسابات', 'البحث وتصميم المنتجات', 'الاستقبال'];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n === null || typeof n !== 'object') return;
    const o = n as Json;
    if (o['control'] === 'core:chart') {
      const p = o['props'] as Json;
      for (const s of p['series'] as Json[]) s['label'] = names[s['label'] as string] ?? s['label'];
      if (p['label'] === 'Sales by quarter and region') p['valueLabel'] = 'المبيعات';
      if (p['goal'] !== undefined) (p['goal'] as Json)['label'] = 'الهدف الشهري';
      if (p['orientation'] === 'horizontal') {
        (p['items'] as Json[]).forEach((it, i) => (it['team'] = teams[i]));
        p['categoryLabel'] = 'الفريق';
        p['valueLabel'] = 'ساعات التطوع';
        p['unit'] = 'ساعة';
      }
    }
    Object.values(o).forEach(walk);
  };
  walk(d.surfaces.visual.views['charts']);
  return d as unknown as Json;
}

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/drawn-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

const open = async (definition: Json, width = 1280): Promise<void> => {
  await page.size(width, 900);
  await page.open({ definition, mode: 'light', section: 'charts', ready: '.oad-c-chart svg' });
};

const direction = async (dir: 'ltr' | 'rtl' | null, lang: string | null): Promise<void> => {
  assert.equal(await page.eval<boolean>(`window.__direction(${JSON.stringify(dir)}, ${JSON.stringify(lang)})`), true);
  await page.settle(60);
};

/** Each plot on the page: the place of every text and mark it draws in the plot's own box, and the text of each text drawn, read without its title. */
interface Plot {
  label: string;
  texts: { text: string; box: Box }[];
  marks: Box[];
  rotated: number;
}
const plots = (): Promise<Plot[]> =>
  page.eval<Plot[]>(`window.__qa('figure.oad-c-chart').map((f) => {
    const svg = f.querySelector('svg.oad-c-chart-svg');
    const o = svg.getBoundingClientRect();
    const at = (el) => { const b = el.getBoundingClientRect(); return { left: b.left - o.left, top: b.top - o.top, right: b.right - o.left, bottom: b.bottom - o.top, width: b.width, height: b.height }; };
    const own = (el) => Array.from(el.childNodes).filter((n) => n.nodeName !== 'title' && n.nodeName !== 'tspan').map((n) => n.textContent).join('');
    const texts = [];
    for (const t of svg.querySelectorAll('text')) {
      const spans = t.querySelectorAll('tspan');
      if (spans.length > 0) for (const s of spans) texts.push({ text: own(s), box: at(s) });
      else texts.push({ text: own(t), box: at(t) });
    }
    return {
      label: f.querySelector('figcaption')?.textContent ?? '',
      texts,
      marks: Array.from(svg.querySelectorAll('.oad-c-mark, .oad-c-chart-goal-plate, .oad-c-chart-goal line')).map(at),
      rotated: svg.querySelectorAll('text[transform]').length,
    };
  })`);

const near = (a: Box, b: Box, what: string): void => {
  for (const k of ['left', 'top', 'right', 'bottom'] as const) assert.ok(Math.abs(a[k] - b[k]) <= 0.5, `${what}: ${k} ${a[k]} in a left-to-right app, ${b[k]} in a right-to-left one`);
};

test('every kind of chart draws its plot at the same place in an app read from right to left, each Arabic text in it isolated', { skip: SKIP, timeout: 120_000 }, async () => {
  await open(arabicCharts());
  const ltr = await plots();
  await direction('rtl', 'ar');
  const rtl = await plots();
  assert.equal(ltr.length, 7, 'the page draws seven charts');
  assert.equal(rtl.length, ltr.length);
  assert.ok(ltr.some((p) => p.rotated > 0), 'one chart turns its category names');
  assert.ok(ltr.some((p) => p.texts.some((t) => t.text.includes('الهدف الشهري'))), 'a goal is labelled');
  ltr.forEach((a, i) => {
    const b = rtl[i]!;
    assert.equal(b.texts.length, a.texts.length, `${a.label}: the same texts`);
    assert.equal(b.marks.length, a.marks.length, `${a.label}: the same marks`);
    a.texts.forEach((t, j) => near(t.box, b.texts[j]!.box, `${a.label}, the text ${JSON.stringify(t.text)}`));
    a.marks.forEach((m, j) => near(m, b.marks[j]!, `${a.label}, mark ${j}`));
    for (const t of a.texts) {
      if (/[\u0590-\u08ff]/u.test(t.text)) assert.ok(t.text.startsWith(FSI) && t.text.endsWith(PDI), `${a.label}: ${JSON.stringify(t.text)} is isolated`);
      else assert.ok(!t.text.includes(FSI), `${a.label}: ${JSON.stringify(t.text)} is drawn as it is`);
    }
  });
  // A goal whose words read from right to left keeps its amount in one piece.
  const goal = ltr.flatMap((p) => p.texts).find((t) => t.text.includes('الهدف الشهري'))!;
  assert.match(goal.text, new RegExp(`^${FSI}الهدف الشهري: ${FSI}[^${PDI}]+${PDI}${PDI}$`, 'u'));
});

/** The tip shown when the pointer rests on a mark: its words, where it stands in the plot, and the name of the mark. */
async function tipOver(mark: string): Promise<{ text: string; box: Box; name: string }> {
  await page.eval(`${mark}.scrollIntoView({ block: 'center' })`);
  await page.settle();
  const b = await page.box(mark);
  await page.mouse('move', { x: 5, y: 5 });
  await page.mouse('move', MovePage.at(b));
  await page.settle(60);
  const text = await page.eval<string>(`window.__q('.oad-c-chart-tip:not([hidden])')?.textContent ?? ''`);
  // Where the tip stands in its plot, which the page around it may place elsewhere.
  const tip = await page.box(`window.__q('.oad-c-chart-tip:not([hidden])')`);
  const plot = await page.box(`${mark}.closest('.oad-c-chart-plot')`);
  const box = { ...tip, left: tip.left - plot.left, right: tip.right - plot.left, top: tip.top - plot.top, bottom: tip.bottom - plot.top };
  const name = await page.eval<string>(`${mark}.getAttribute('aria-label')`);
  return { text, box, name };
}

const barMark = `window.__qa('.oad-c-chart .oad-c-bar[data-index="1"][data-series="0"]')[0]`;
const sliceMark = `window.__qa('.oad-c-chart .oad-c-slice[data-index="0"]')[0]`;

test('the tip of a value keeps app texts and numbers in one piece in an app read from right to left, and stands where it stands in one read from left to right', { skip: SKIP, timeout: 120_000 }, async () => {
  await open(arabicCharts());
  const bar = await tipOver(barMark);
  const slice = await tipOver(sliceMark);
  // Read from left to right, Arabic names are isolated and the numbers, which hold no right-to-left character, are as they are.
  const [cat, rest] = bar.name.split(', ') as [string, string];
  const [series, value] = rest.split(': ') as [string, string];
  assert.equal(bar.text, `${FSI}${cat}${PDI}, ${FSI}${series}${PDI}: ${value}`);
  // The pie names its slices in English: its tip is exactly the name of the slice.
  assert.equal(slice.text, slice.name);
  await direction('rtl', 'ar');
  const barR = await tipOver(barMark);
  const sliceR = await tipOver(sliceMark);
  assert.equal(barR.text, `${FSI}${cat}${PDI}, ${FSI}${series}${PDI}: ${FSI}${value}${PDI}`);
  const m = /^(.+): (.+) \((.+)\)$/u.exec(slice.name)!;
  assert.equal(sliceR.text, `${m[1]}: ${FSI}${m[2]}${PDI} (${FSI}${m[3]}${PDI})`);
  near(bar.box, barR.box, 'the tip of a bar');
  near(slice.box, sliceR.box, 'the tip of a slice');
});

test('in a scatter the arrow keys move across the plot the way they point, whatever the order of the records', { skip: SKIP, timeout: 120_000 }, async () => {
  await open(arabicCharts());
  await direction('rtl', 'ar');
  const plot = `window.__qa('figure.oad-c-chart').find((f) => f.querySelector('.oad-c-point') !== null && f.querySelector('.oad-c-line') === null).querySelector('.oad-c-chart-plot')`;
  await page.eval(`${plot}.scrollIntoView({ block: 'center' })`);
  await page.eval(`${plot}.focus()`);
  // The harness types no arrow keys: the plot is given them as it would hear them.
  const press = (key: string): Promise<unknown> => page.eval(`${plot}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify('KEY')}.replace('KEY', ${JSON.stringify(key)}), bubbles: true, cancelable: true }))`);
  const at = (): Promise<number> => page.eval<number>(`(() => { const p = ${plot}; const m = p.querySelector('#' + CSS.escape(p.getAttribute('aria-activedescendant'))); const b = m.getBoundingClientRect(); return b.left + b.width / 2; })()`);
  await press('Home');
  const xs = [await at()];
  for (let i = 0; i < 12; i++) {
    await press('ArrowRight');
    xs.push(await at());
  }
  const rightmost = Math.max(...xs);
  const first = xs.findIndex((x) => x === rightmost);
  // From the first record the right arrow only ever moves right, until the last point at the right.
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i]! >= xs[i - 1]! - 0.01, `the right arrow moved from ${xs[i - 1]} to ${xs[i]}`);
  assert.ok(first > 0 && xs.slice(first).every((x) => x === rightmost));
  const back = [rightmost];
  for (let i = 0; i < 12; i++) {
    await press('ArrowLeft');
    back.push(await at());
  }
  for (let i = 1; i < back.length; i++) assert.ok(back[i]! <= back[i - 1]! + 0.01, `the left arrow moved from ${back[i - 1]} to ${back[i]}`);
  assert.equal(back[back.length - 1], Math.min(...back, ...xs), 'the left arrow reaches the point at the left');
});
