/**
 * Names in Japanese writing on a chart, in a real browser. A character of
 * Chinese, Japanese or Korean writing is as wide as the text is high, wider
 * than a Latin letter, and the drawing gives a name the room its characters
 * take. On the gallery's Charts page with Japanese names, at four widths
 * from a desktop's to a phone's: every name beside bars on their side stays
 * inside the drawing, and the names under upright bars and points do not run
 * into one another. Runs only when OAD_CHROME holds the path of a Chrome
 * binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './helpers.ts';
import { MovePage, SKIP } from './move-harness.ts';
import type { Box } from './move-harness.ts';

type Json = Record<string, unknown>;
const GALLERY = JSON.parse(readFileSync(join(repo, 'examples', 'component-gallery', 'component-gallery.oad.json'), 'utf8')) as Json;

const TEAMS = ['新規顧客の研修と受け入れ準備', '倉庫と配送', '北部地域の売掛金と回収および提携先の管理', '製品の調査と設計', '受付'];

/** The gallery with the names its charts draw in Japanese. */
function japaneseCharts(): Json {
  const d = structuredClone(GALLERY) as { state: Record<string, { initial: Json[] }>; surfaces: { visual: { views: Record<string, unknown> } } };
  d.state['sales']!.initial.forEach((q, i) => (q['quarter'] = `第${i + 1}四半期`));
  const months = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月'];
  d.state['traffic']!.initial.forEach((m, i) => (m['month'] = `二〇二四年${months[i]}`));
  const names: Record<string, string> = { North: '北部', South: '南部', Online: 'オンライン', Web: 'ウェブ', Mobile: 'モバイル', Score: '得点', Hours: '時間' };
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n === null || typeof n !== 'object') return;
    const o = n as Json;
    if (o['control'] === 'core:chart') {
      const p = o['props'] as Json;
      for (const s of p['series'] as Json[]) s['label'] = names[s['label'] as string] ?? s['label'];
      if (p['goal'] !== undefined) (p['goal'] as Json)['label'] = '月間目標';
      if (p['orientation'] === 'horizontal') (p['items'] as Json[]).forEach((it, i) => (it['team'] = TEAMS[i]));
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

/** Each plot on the page: its width, the names beside bars on their side, and the upright names under the plot, each with its place in the drawing's own box. */
interface Names {
  label: string;
  width: number;
  side: { text: string; box: Box }[];
  under: { text: string; box: Box }[];
}
const names = (): Promise<Names[]> =>
  page.eval<Names[]>(`window.__qa('figure.oad-c-chart').map((f) => {
    const svg = f.querySelector('svg.oad-c-chart-svg');
    const o = svg.getBoundingClientRect();
    const at = (el) => { const b = el.getBoundingClientRect(); return { left: b.left - o.left, top: b.top - o.top, right: b.right - o.left, bottom: b.bottom - o.top, width: b.width, height: b.height }; };
    const own = (el) => Array.from(el.childNodes).filter((n) => n.nodeName !== 'title').map((n) => n.textContent).join('');
    return {
      label: f.querySelector('figcaption')?.textContent ?? '',
      width: o.width,
      side: Array.from(svg.querySelectorAll('text.oad-c-chart-name-tick')).map((t) => ({ text: own(t), box: at(t) })),
      under: Array.from(svg.querySelectorAll('.oad-c-chart-axis > text.oad-c-chart-tick:not(.oad-c-chart-name-tick):not([transform])')).map((t) => ({ text: own(t), box: at(t) })),
    };
  })`);

test('names in Japanese writing keep inside the drawing beside bars on their side, and apart from one another under upright bars and points', { skip: SKIP, timeout: 120_000 }, async () => {
  let wrapped = 0;
  for (const width of [1280, 820, 600, 390]) {
    await page.size(width, 900);
    await page.open({ definition: japaneseCharts(), mode: 'light', section: 'charts', ready: '.oad-c-chart svg' });
    const plots = await names();
    assert.equal(plots.length, 7, 'the page draws seven charts');
    const sideways = plots.filter((p) => p.side.length > 0);
    assert.equal(sideways.length, 1, 'one chart draws its bars on their side');
    assert.equal(sideways[0]!.side.length, TEAMS.length);
    for (const p of plots) {
      for (const n of p.side) {
        assert.ok(n.box.left >= -0.5, `${p.label} at ${width}: the name ${JSON.stringify(n.text)} begins at ${n.box.left}, left of the drawing`);
        if (n.text !== TEAMS.find((t) => t === n.text)) wrapped += 1;
      }
      const row = [...p.under].sort((a, b) => a.box.left - b.box.left);
      row.forEach((n, i) => {
        const next = row[i + 1];
        if (next !== undefined) assert.ok(n.box.right <= next.box.left + 0.5, `${p.label} at ${width}: ${JSON.stringify(n.text)} ends at ${n.box.right}, and ${JSON.stringify(next.text)} begins at ${next.box.left}`);
      });
    }
  }
  assert.ok(wrapped > 0, 'at some width a name is drawn on two lines or cut');
});
