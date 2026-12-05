/**
 * The box the look estimates for a text of a canvas is close to the text as
 * Chrome draws it: its width near the text's advance for numbers, capitals,
 * words and sentences, and its top and bottom near the top of capitals and
 * digits and the baseline, in Inter (the typeface the host serves), in the
 * system's interface typeface it falls back to and in the generic
 * sans-serif, at weights 400 and 600. Runs only when OAD_CHROME holds the
 * path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEXT_BOX, textWidth } from '../src/look-canvas.ts';
import { repo } from './look-fixtures.ts';

const CHROME = process.env['OAD_CHROME'];

/** Texts of the kinds a canvas shows, in Latin letters and digits. */
const SAMPLES = ['1', '7', '10', '12', '42', '64', '99', '100', '2048', '1234567890', 'A', 'W', 'I', 'OK', 'Score', 'Start', 'Level 3', 'Score: 120', 'you win', 'Game over', 'Next turn', 'Hello, world!', 'Players', 'little', 'jilt', 'minimum', 'Total 45%', 'x2', 'Paused', 'Your move'];
/** Texts of other scripts, drawn with the system's typefaces. */
const OTHER = ['Привет', 'Ελλάδα', 'مرحبا', 'שלום', '漢字', 'かな', '한국어'];
/** Texts whose ink runs from the top of capitals or digits to the baseline. */
const CAPS = ['10', '1234567890', 'OK', 'HELLO', 'W', 'Total 45%'];
const FONTS = [
  ['Inter', '"Inter", system-ui, sans-serif'],
  ['system-ui', 'system-ui, sans-serif'],
  ['sans-serif', 'sans-serif'],
] as const;
/** The font size the samples are drawn at, in pixels. */
const SIZE = 100;
/**
 * The range the estimated width over the true width keeps for the Latin samples of two characters or more, for those of
 * one character (where typefaces differ most: the digit 1 is 0.36 of the size wide in Inter and 0.56 in the generic
 * sans-serif), and for the other scripts.
 */
const WIDTH_RANGE = [0.8, 1.15] as const;
const ONE_RANGE = [0.75, 1.25] as const;
const OTHER_RANGE = [0.6, 1.5] as const;
/** How near the estimated top and bottom are to the ink of capitals and digits, in units of the font size. */
const HEIGHT_NEAR = 0.05;

/** For each typeface, weight and text: its advance, and its ink above and below a middle baseline, in units of the font size. */
type Measured = Record<string, { advance: number; up: number; down: number }>;

function measure(chrome: string): Measured {
  const font = readFileSync(join(repo, 'packages/web/assets/fonts/InterVariable.woff2')).toString('base64');
  const texts = [...new Set([...SAMPLES, ...OTHER, ...CAPS])];
  const page = `<!doctype html><meta charset="utf-8"><body><script>
const face = new FontFace('Inter', Uint8Array.from(atob('${font}'), (c) => c.charCodeAt(0)).buffer, { weight: '100 900' });
document.fonts.add(face);
face.load().then(() => {
  const g = document.createElement('canvas').getContext('2d');
  const out = {};
  for (const [name, family] of ${JSON.stringify(FONTS)}) {
    for (const weight of ['400', '600']) {
      g.font = weight + ' ${SIZE}px ' + family;
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      for (const s of ${JSON.stringify(texts)}) {
        const m = g.measureText(s);
        out[name + ' ' + weight + ' | ' + s] = { advance: m.width / ${SIZE}, up: m.actualBoundingBoxAscent / ${SIZE}, down: m.actualBoundingBoxDescent / ${SIZE} };
      }
    }
  }
  document.body.textContent = 'MEASURED' + JSON.stringify(out) + 'END';
});
</script>`;
  const dir = mkdtempSync(join(tmpdir(), 'oad-text-box-'));
  try {
    writeFileSync(join(dir, 'measure.html'), page);
    const run = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(dir, 'profile')}`, '--virtual-time-budget=10000', '--dump-dom', pathToFileURL(join(dir, 'measure.html')).href], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
    const found = /MEASURED(.*)END/s.exec(run.stdout ?? '');
    assert.ok(found !== null, `Chrome gave no measurements: ${String(run.error ?? '')} ${(run.stderr ?? '').slice(0, 400)}`);
    return JSON.parse(found[1]!) as Measured;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the estimated box of a text is close to the text as Chrome draws it, in every typeface and weight', { skip: CHROME === undefined ? 'set OAD_CHROME to the path of a Chrome binary' : false }, (t) => {
  const measured = measure(CHROME!);
  const ratios = (list: readonly string[]) => {
    const out: { ratio: number; at: string }[] = [];
    for (const [key, m] of Object.entries(measured)) {
      const text = key.split(' | ')[1]!;
      if (list.includes(text)) out.push({ ratio: textWidth(text) / m.advance, at: key });
    }
    return out.sort((a, b) => a.ratio - b.ratio);
  };
  const say = (what: string, list: { ratio: number; at: string }[]) => {
    const mean = list.reduce((n, r) => n + r.ratio, 0) / list.length;
    t.diagnostic(`${what}: estimated width over true width from ${list[0]!.ratio.toFixed(3)} (${list[0]!.at}) to ${list[list.length - 1]!.ratio.toFixed(3)} (${list[list.length - 1]!.at}), mean ${mean.toFixed(3)}`);
    return mean;
  };
  const latin = ratios(SAMPLES.filter((s) => [...s].length > 1));
  const mean = say('Latin texts of two characters or more', latin);
  assert.ok(latin[0]!.ratio >= WIDTH_RANGE[0] && latin[latin.length - 1]!.ratio <= WIDTH_RANGE[1], JSON.stringify([latin[0], latin[latin.length - 1]]));
  const ones = ratios(SAMPLES.filter((s) => [...s].length === 1));
  say('Latin texts of one character', ones);
  assert.ok(ones[0]!.ratio >= ONE_RANGE[0] && ones[ones.length - 1]!.ratio <= ONE_RANGE[1], JSON.stringify([ones[0], ones[ones.length - 1]]));
  // Never larger than the truth on the whole: the mean stays at or under 1.
  assert.ok(mean <= 1.0, String(mean));
  const other = ratios(OTHER);
  say('other scripts', other);
  assert.ok(other[0]!.ratio >= OTHER_RANGE[0] && other[other.length - 1]!.ratio <= OTHER_RANGE[1], JSON.stringify([other[0], other[other.length - 1]]));
  let far = 0;
  for (const [key, m] of Object.entries(measured)) {
    if (!CAPS.includes(key.split(' | ')[1]!)) continue;
    far = Math.max(far, Math.abs(TEXT_BOX.above - m.up), Math.abs(TEXT_BOX.below - m.down));
  }
  t.diagnostic(`estimated top and bottom within ${far.toFixed(3)} of the ink of capitals and digits, in units of the font size`);
  assert.ok(far <= HEIGHT_NEAR, String(far));
});
