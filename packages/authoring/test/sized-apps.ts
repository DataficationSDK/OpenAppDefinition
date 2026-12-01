/**
 * Valid apps of a size asked for, in bytes as compact JSON in UTF-8: many
 * views of texts, figures and buttons, and long notes kept in the state, as
 * a large app written by hand would have them. Each view says "View n" in
 * its title, and its first button reads "Add from n.0".
 */
import { digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { pngOfLength } from '../../core/test/pictures.ts';

const WORDS = 'river stone garden lantern harbor meadow orchard summit valley willow beacon cedar delta ember fjord grove'.split(' ');

/** A text of `n` characters made of words, the same for the same seed. */
function words(n: number, seed: number): string {
  let s = '';
  let i = seed;
  while (s.length < n) {
    s += WORDS[i % WORDS.length]! + (i % 7 === 0 ? '. ' : ' ');
    i = (i * 31 + 7) % 9973;
  }
  return s.slice(0, n).trim();
}

function build(views: number, notes: number, filler: string): Record<string, unknown> {
  const state: Record<string, unknown> = { count: { type: 'integer', initial: 0, description: 'Presses so far.' } };
  for (let i = 0; i < notes; i++) state[`note${i}`] = { type: 'string', initial: words(1500, i), description: `Note ${i} kept with the app.` };
  const shown: Record<string, unknown> = {};
  for (let v = 0; v < views; v++) {
    const children: unknown[] = [];
    for (let c = 0; c < 8; c++) {
      children.push({ control: 'core:text', props: { value: words(220, v * 13 + c) } });
      children.push({ control: 'core:stat', props: { label: `Measure ${c}`, value: '=state.count' } });
      children.push({ control: 'core:button', props: { label: `Add from ${v}.${c}` }, on: { press: { run: 'add' } } });
    }
    shown[`view${v}`] = { title: `View ${v}`, body: { control: 'core:stack', children } };
  }
  return {
    oad: '0.2',
    id: 'com.example.large',
    version: '1.0.0',
    meta: { name: 'Large app', description: `An app built to measure how the tools handle size.${filler}` },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state,
    actions: { add: { description: 'Count one more.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
    surfaces: { visual: { start: 'view0', views: shown } },
  };
}

/** The size of a value as compact JSON in UTF-8, in bytes. */
export function compactBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/** A valid app of exactly `bytes` bytes as compact JSON, `bytes` at least 2000. */
export function sizedApp(bytes: number): Record<string, unknown> {
  const base = compactBytes(build(0, 0, ''));
  const view = compactBytes(build(2, 0, '')) - compactBytes(build(1, 0, ''));
  const note = compactBytes(build(1, 1, '')) - compactBytes(build(1, 0, ''));
  // About a third of it in the state's notes, the rest in views.
  const notes = Math.max(0, Math.floor(bytes / 3 / note));
  let views = Math.max(1, Math.floor((bytes - notes * note - base) / view));
  let app = build(views, notes, '');
  while (compactBytes(app) > bytes - 2 && views > 1) app = build(--views, notes, '');
  const pad = bytes - compactBytes(app);
  if (pad < 0) throw new Error(`no app of ${bytes} bytes can be built this way`);
  app = build(views, notes, pad === 0 ? '' : ` ${'x'.repeat(pad - 1)}`);
  if (compactBytes(app) !== bytes) throw new Error(`the app is ${compactBytes(app)} bytes, not ${bytes}`);
  return app;
}

/**
 * The text of a file of `app` written with two-space indentation, carrying
 * pictures of `chars` characters of base64 in all in an `assets` member, in
 * entries of at most 1048576 characters each: real PNG pictures, made here.
 */
export function fileWithPictures(app: Record<string, unknown>, chars: number): string {
  const assets: Record<string, unknown> = {};
  let left = chars;
  for (let i = 0; left > 0; i++) {
    const n = Math.min(left, 1_048_576);
    const bytes = pngOfLength((Math.floor(n / 4) * 3), 2, 2 + i);
    assets[`picture${i}`] = { type: 'image/png', digest: digestBytesSync(bytes), data: encodeBase64(bytes), width: 2, height: 2 + i };
    left -= n;
  }
  return `${JSON.stringify({ ...app, assets }, null, 2)}\n`;
}
