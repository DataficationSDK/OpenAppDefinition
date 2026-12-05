/**
 * The app of the guide's topic on code modules runs as the topic says: in a
 * look, each of its two actions runs the one module and the screen shows
 * the stamps it found; a call the module fails is handled by the step's
 * `orElse`; and in the chat's preview, which refuses every module, the app
 * says the stamps could not be worked out, and the page says once that the
 * preview cannot run the app's own code.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { guideExamplePath } from '../src/guide.ts';
import { look } from '../src/look.ts';
import { startApp } from '../src/screen/app.ts';
import type { RunningApp, ScreenLine } from '../src/screen/types.ts';
import { tempRoot } from './drafts-fixtures.ts';

const postage = (): Record<string, unknown> => JSON.parse(readFileSync(guideExamplePath('postage'), 'utf8')) as Record<string, unknown>;

/** The text the screen shows last, from a look's screen. */
function said(text: string): string {
  const lines = text.split('\n').filter((l) => /^\s+- paragraph \(text\) /.test(l));
  return (lines.at(-1) ?? '').replace(/^\s+- paragraph \(text\) /, '');
}

test('in a look, both actions of the postage example run its one module and the screen shows what it found', async () => {
  const result = await look(
    { definition: guideExamplePath('postage'), sample: false },
    { acts: [{ press: 'Stamp a letter' }, { set: 'Parcel weight in grams', value: 1200 }, { press: 'Stamp a parcel' }], timeoutMs: 60_000 },
  );
  assert.equal(result.ok, true, JSON.stringify(result.failure ?? result.diagnostics));
  assert.equal(result.checks?.warnings, 0);
  const screens = result.screens ?? [];
  assert.equal(screens.length, 4);
  assert.equal(said(screens[0]!.text), '"Press a button to see which stamps to use."');
  // Thirty and thirty: taking the largest stamp first would leave ten cents that no stamp pays.
  assert.equal(said(screens[1]!.text), '"A letter: 60 cents in 2 stamps, 30 + 30."');
  assert.equal(said(screens[3]!.text), '"A parcel of 1200 g: 270 cents in 6 stamps, 50 + 50 + 50 + 50 + 50 + 20."');
  for (const s of screens) assert.deepEqual(s.problems, [], s.after);
});

test('a postage no mix of stamps makes fails the module, and the step goes on with its orElse', async (t) => {
  const { root } = tempRoot(t);
  const doc = postage() as { state: Record<string, { initial?: unknown }> };
  doc.state['letterPostage']!.initial = 65;
  const file = join(root, 'postage.oad.json');
  writeFileSync(file, JSON.stringify(doc));
  const result = await look({ definition: file, sample: false }, { acts: [{ press: 'Stamp a letter' }], timeoutMs: 60_000 });
  assert.equal(result.ok, true);
  const screens = result.screens ?? [];
  assert.equal(said(screens[1]!.text), '"A letter: no mix of your stamps makes 65 cents."');
  assert.deepEqual(screens[1]!.problems, [], 'the action did not fail');
});

const windows: Window[] = [];
const running: RunningApp[] = [];
after(async () => {
  for (const r of running) await r.stop();
  for (const w of windows) await w.happyDOM.close();
});

test('in the chat preview, which refuses every module, the app says the stamps could not be worked out, and the page says why once', async () => {
  const w = new Window({ url: 'about:blank', width: 800, height: 600 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const lines: ScreenLine[] = [];
  const app = await startApp(root, { oadScreen: 1, app: 'postage', definition: postage() }, { mode: 'light', locale: 'en-US', timeZone: 'UTC', say: (line) => lines.push(line) });
  running.push(app);
  assert.equal(app.open, true);
  const shadow = (): ShadowRoot => (root.querySelector('.oad-host') as HTMLElement).shadowRoot!;
  const text = (): string => (shadow().querySelector('.oad-root')?.textContent ?? '').replace(/\s+/g, ' ');
  const until = async (what: string, ok: () => boolean): Promise<void> => {
    const end = Date.now() + 20_000;
    while (!ok()) {
      if (Date.now() > end) assert.fail(`never: ${what}; the screen shows: ${text()}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await until('drawn', () => text().includes('Stamp a letter'));
  const press = (label: string): void => {
    const button = [...shadow().querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === label);
    assert.ok(button !== undefined, `no button ${label}`);
    (button as HTMLButtonElement).click();
  };
  press('Stamp a letter');
  await until('handled', () => text().includes('A letter: the stamps could not be worked out here.'));
  press('Stamp a parcel');
  await until('handled again', () => text().includes('A parcel of 1200 g: the stamps could not be worked out here.'));
  assert.deepEqual(lines, [{ kind: 'code' }]);
});
