/**
 * The preview in the page, for an app that includes another: the included
 * definitions travel in the screen's data and join the page's registry, so
 * the part's view is drawn inside the parent's and a press on the parent
 * reaches the part. Without them the page says it cannot show the app. In a
 * page made by happy-dom.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { MAX_INCLUDED, startApp } from '../src/screen/app.ts';
import { BEYOND_LINE } from '../src/screen/words.ts';
import { MAX_INCLUDED_DRAFTS } from '../src/drafts-parts.ts';
import type { RunningApp, ScreenData } from '../src/screen/types.ts';

const windows: Window[] = [];
const running: RunningApp[] = [];
after(async () => {
  for (const r of running) await r.stop();
  for (const w of windows) await w.happyDOM.close();
});

function example(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`../guide/examples/${name}.oad.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
}

async function open(definition: unknown, extra: Partial<ScreenData> = {}): Promise<{ text(): string; press(label: string): void }> {
  const w = new Window({ url: 'about:blank', width: 800, height: 600 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const app = await startApp(root, { oadScreen: 1, app: 'test', definition, ...extra }, { mode: 'light', locale: 'en-US', timeZone: 'UTC' });
  running.push(app);
  const shadow = (): ShadowRoot | null => (root.querySelector('.oad-host') as HTMLElement | null)?.shadowRoot ?? null;
  const text = (): string => (shadow()?.textContent ?? '').replace(/\s+/g, ' ');
  return {
    text,
    press(label) {
      const found = [...(shadow()?.querySelectorAll('button') ?? [])].find((b) => (b.textContent ?? '').trim() === label);
      assert.ok(found !== undefined, `no button ${label} in: ${text()}`);
      (found as HTMLButtonElement).click();
    },
  };
}

async function until(what: string, ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`waited for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('the page takes as many included definitions as an app may include at the largest setting, since the tools hold an app to their own before they send it', () => {
  assert.equal(MAX_INCLUDED, 1024);
  assert.ok(MAX_INCLUDED >= MAX_INCLUDED_DRAFTS);
});

test('with the included definition in its data, the preview draws the part inside the parent, and a press on the parent reaches the part and its event the parent', async () => {
  const gift = example('gift');
  (gift['state'] as Record<string, Record<string, unknown>>)['price']!['initial'] = 40;
  const page = await open(gift, { included: [example('jar')] });
  await until('the part drawn', () => page.text().includes('40 dollars to go.'));
  assert.ok(page.text().includes('2 weeks to go at 20 dollars a week.'), page.text());
  page.press("Save this week's 20 dollars");
  await until('the part changed', () => page.text().includes('20 dollars to go.'));
  page.press("Save this week's 20 dollars");
  await until('the parent heard the part', () => page.text().includes('Enough was saved on'));
  assert.ok(page.text().includes('The goal is reached.'), page.text());
});

test('without its included definition, or with more of them than an app may include, the preview says it cannot show the app', async () => {
  const none = await open(example('gift'));
  await until('the line', () => none.text().includes(BEYOND_LINE));
  const many = await open(example('gift'), { included: Array.from({ length: MAX_INCLUDED + 1 }, () => example('jar')) });
  await until('the line', () => many.text().includes(BEYOND_LINE));
  // Something that is not a definition is not taken either.
  const odd = await open(example('gift'), { included: ['jar' as unknown as Record<string, unknown>] });
  await until('the line', () => odd.text().includes(BEYOND_LINE));
});
