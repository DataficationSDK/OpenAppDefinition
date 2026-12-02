/**
 * A diagram in an app read from right to left, in a real browser: its stage
 * keeps the same geometry with `dir="rtl"` on the app's region as without it
 * (every band, line, box, group name, connection label and box text at the
 * same place), each text on the stage is ordered by its own words in both,
 * and the person symbol stands before a person's words as the app reads. Runs
 * only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';
import type { Box } from './move-harness.ts';
import { textDirection } from '../src/direction.ts';

type Json = Record<string, unknown>;

const DIAGRAM: Json = {
  label: 'متجر على الويب',
  groups: [
    { id: 'people', label: 'الناس' },
    { id: 'front', label: 'الواجهة الأمامية' },
    { id: 'back', label: 'Back end' },
  ],
  boxes: [
    { id: 'buyer', label: 'المشتري', detail: 'على هاتف أو حاسوب', group: 'people', kind: 'person' },
    { id: 'staff', label: 'Shop staff', detail: 'packs and refunds', group: 'people', kind: 'person' },
    { id: 'web', label: 'المتجر (الويب)', detail: 'الصفحات والسلة', group: 'front' },
    { id: 'admin', label: 'Back office', detail: 'الطلبات والمخزون', group: 'front' },
    { id: 'api', label: 'واجهة الطلبات API', detail: 'v2.1 (beta)', group: 'back' },
    { id: 'db', label: 'الطلبات', detail: 'قاعدة بيانات', group: 'back', kind: 'store' },
  ],
  connections: [
    { from: 'buyer', to: 'web', label: 'يتسوق' },
    { from: 'staff', to: 'admin', label: 'manages' },
    { from: 'web', to: 'api', label: 'يرسل الطلب!' },
    { from: 'admin', to: 'api' },
    { from: 'api', to: 'db', label: 'يحفظ' },
  ],
};

const DEFINITION: Json = {
  oad: '0.2',
  id: 'com.example.diagram-direction',
  version: '1.0.0',
  meta: { name: 'Diagram', description: 'A diagram in either direction.', icon: 'edit' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  surfaces: { visual: { start: 'home', views: { home: { title: 'Diagram', body: { control: 'core:diagram', props: DIAGRAM } } } } },
};

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/drawn-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

/** What the stage holds, each in the stage's own box: what the layout places, the texts on it with the direction each is laid out in, and the person symbols beside their words. */
interface Stage {
  placed: { what: string; box: Box }[];
  texts: { text: string; direction: string; box: Box; inPerson: boolean }[];
  people: { glyph: Box; words: Box }[];
}
const stage = (): Promise<Stage> =>
  page.eval<Stage>(`(() => {
    const st = window.__q('.oad-c-diagram-stage');
    const o = st.getBoundingClientRect();
    const at = (el) => { const b = el.getBoundingClientRect(); return { left: b.left - o.left, top: b.top - o.top, right: b.right - o.left, bottom: b.bottom - o.top, width: b.width, height: b.height }; };
    const placed = Array.from(st.children).map((el) => ({ what: el.className.baseVal ?? el.className, box: at(el) }));
    for (const p of st.querySelectorAll('path')) if (p.closest('.oad-c-diagram-glyph') === null) placed.push({ what: 'path ' + p.getAttribute('d'), box: at(p) });
    const texts = Array.from(st.querySelectorAll('.oad-c-diagram-band-name, .oad-c-diagram-tag, .oad-c-diagram-label, .oad-c-diagram-detail')).map((el) => ({ text: el.textContent, direction: getComputedStyle(el).direction, box: at(el), inPerson: el.closest('[data-kind="person"]') !== null }));
    const people = Array.from(st.querySelectorAll('.oad-c-diagram-box[data-kind="person"]')).map((b) => ({ glyph: at(b.querySelector('.oad-c-diagram-glyph')), words: at(b.querySelector('.oad-c-diagram-text')) }));
    return { placed, texts, people };
  })()`);

const near = (a: Box, b: Box, what: string): void => {
  for (const k of ['left', 'top', 'right', 'bottom'] as const) assert.ok(Math.abs(a[k] - b[k]) <= 0.5, `${what}: ${k} ${a[k]} in a left-to-right app, ${b[k]} in a right-to-left one`);
};

for (const width of [1280, 420]) {
  test(`a diagram ${width} pixels wide keeps its stage in an app read from right to left, each text ordered by its own words`, { skip: SKIP, timeout: 120_000 }, async () => {
    await page.size(width, 900);
    await page.open({ definition: DEFINITION, mode: 'light', ready: '.oad-c-diagram-box' });
    const ltr = await stage();
    assert.equal(await page.eval<boolean>(`window.__direction('rtl', 'ar')`), true);
    await page.settle(80);
    const rtl = await stage();
    assert.equal(rtl.placed.length, ltr.placed.length);
    assert.ok(ltr.texts.length >= 14, `the stage holds its texts (${ltr.texts.length})`);
    ltr.placed.forEach((p, i) => near(p.box, rtl.placed[i]!.box, p.what));
    ltr.texts.forEach((t, i) => {
      const r = rtl.texts[i]!;
      assert.equal(r.text, t.text);
      for (const [d, side] of [[t, 'left to right'], [r, 'right to left']] as const) assert.equal(d.direction, textDirection(d.text), `${d.text} is ordered by its own words in an app read ${side}`);
      if (!t.inPerson) near(t.box, r.box, t.text);
    });
    // The person symbol stands before the words: at their left in an app read from left to right, at their right in one read from right to left.
    assert.equal(ltr.people.length, 2);
    for (const p of ltr.people) assert.ok(p.glyph.right <= p.words.left + 0.5);
    for (const p of rtl.people) assert.ok(p.glyph.left >= p.words.right - 0.5);
    // The person's box stays where it is; only the symbol and the words change sides inside it.
    ltr.people.forEach((p, i) => {
      const r = rtl.people[i]!;
      assert.ok(Math.abs(Math.min(p.glyph.left, p.words.left) - Math.min(r.glyph.left, r.words.left)) <= 0.5);
      assert.ok(Math.abs(Math.max(p.glyph.right, p.words.right) - Math.max(r.glyph.right, r.words.right)) <= 0.5);
    });
  });
}
