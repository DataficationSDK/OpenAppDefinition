/**
 * Pictures turned by their EXIF orientation, shown by the host that runs in a
 * page, in headless Chrome: each `core:image` shows its picture at the size
 * its entry gives, and a canvas scene draws it turned as that size says.
 * Every picture is made by the tests. Runs only when OAD_CHROME holds the
 * path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { makeAssetEntry } from '@openappdefinition/core';
import type { AssetEntry } from '@openappdefinition/core';
import { pkg, repo } from './helpers.ts';
import { Browser, CHROME, SKIP, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { coreCatalogs } from './keys-follow-fixture.ts';
import { PICTURE_PROBES } from './assets-fixture.ts';
import { jpegHalves, pngWith, webpWith } from '../../core/test/located-pictures.ts';

function entry(bytes: Uint8Array): AssetEntry {
  const made = makeAssetEntry(bytes, { withData: true });
  if (!made.ok) throw new Error(made.message);
  return made.entry;
}

/** Stored 32 by 16 with the left half light: the orientations 5 and 6 show it 16 by 32 with light on top, 7 and 8 with light below. */
const TURNED = [5, 6, 7, 8];
const ASSETS: Record<string, AssetEntry> = {
  o1: entry(jpegHalves(32, 16, 1)),
  ...Object.fromEntries(TURNED.map((o) => [`o${o}`, entry(jpegHalves(32, 16, o))])),
  png6: entry(pngWith({ exif: { gps: false, orientation: 6 } })),
  webp6: entry(webpWith({ exif: { gps: false, orientation: 6 } })),
};

function turnedApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.turned',
    version: '1.0.0',
    meta: { name: 'Turned', description: 'Shows photos turned by their orientation.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    assets: ASSETS,
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Home',
            body: {
              control: 'core:stack',
              children: [
                ...Object.keys(ASSETS).map((name) => ({ control: 'core:image', props: { source: `asset:${name}`, alt: `Picture ${name}`, size: 'small' } })),
                {
                  control: 'core:canvas',
                  props: {
                    label: 'Turned board',
                    aspect: 2,
                    // Four boxes of 1 by 2, the shape the turned photos show at.
                    scene: TURNED.map((o, k) => ({ kind: 'image', x: k * 0.25, y: 0, width: 0.25, height: 1, source: `asset:o${o}` })),
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
}

function page(): string {
  const src = (p: string) => JSON.stringify(join(repo, p));
  return `
import { mountLocalApp, webControls } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
import { Host } from ${src('packages/runtime/src/index.ts')};
import { MemoryRegistry } from ${src('packages/core/src/index.ts')};
const CATALOGS = ${JSON.stringify(coreCatalogs())};
window.__open = async (definition) => {
  const registry = new MemoryRegistry();
  for (const c of CATALOGS) registry.tryAdd(c);
  const approver = { async decide(requests) { const out = {}; for (const r of requests) out[[...r.part, r.name].join('.')] = {}; return out; } };
  const host = new Host({ registry, approver, controls: webControls, maxUnattended: 0 });
  const mounted = await mountLocalApp(document.getElementById('stage'), { host, registry, definition, load: { principal: { id: 'pat', kind: 'person', name: 'Pat', roles: [], onBehalfOf: null }, instance: 'turned' }, activationDelayMs: 0, mode: 'light' });
  return mounted.loaded.ok ? 'open' : mounted.loaded.error.message;
};
${PICTURE_PROBES}
`;
}

let dir = '';
let served: Served | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-turned-'));
  writeFileSync(join(dir, 'entry.js'), page());
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  served = await serve(dir, '/', { '/page/': { body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Turned</title></head><body><div id="stage"></div><script type="module" src="/page.js"></script></body></html>' } });
});

after(async () => {
  await served?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a turned photo shows at the size its entry gives, in an image and in a canvas scene', { skip: SKIP, timeout: 120_000 }, async () => {
  const browser = await Browser.start(CHROME!, 1000, 1600);
  try {
    await browser.send('Page.navigate', { url: `${served!.origin}/page/` });
    await until('the page script', async () => (await browser.value('typeof window.__open === "function"').catch(() => false)) === true);
    assert.equal(await browser.value(`window.__open(${JSON.stringify(turnedApp())})`), 'open');
    type Shown = { alt: string; width: number; height: number; complete: boolean };
    const names = Object.keys(ASSETS);
    const images = await until('the pictures to load', async () => {
      const list = (await browser.value('window.__images()')) as Shown[];
      return list.length === names.length && list.every((i) => i.complete && i.width > 0) ? list : null;
    });
    assert.deepEqual(
      images.map((i) => [i.alt, i.width, i.height]),
      names.map((n) => [`Picture ${n}`, ASSETS[n]!.width, ASSETS[n]!.height]),
      'each picture shows at the size of its entry',
    );
    assert.deepEqual(names.map((n) => [n, ASSETS[n]!.width, ASSETS[n]!.height]), [
      ['o1', 32, 16],
      ['o5', 16, 32],
      ['o6', 16, 32],
      ['o7', 16, 32],
      ['o8', 16, 32],
      ['png6', 2, 3],
      ['webp6', 5, 4],
    ]);
    // In the canvas, each turned photo fills a box of its own shape, light where its orientation puts the stored left half.
    const gray = async (fx: number, fy: number): Promise<number | null> => {
      const v = (await browser.value(`window.__pixel("Turned board", ${fx}, ${fy})`)) as number[] | null;
      return v !== null && v[3] === 255 ? v[0]! : null;
    };
    for (const [k, o] of TURNED.entries()) {
      // Until the photo is drawn: its two halves differ, where the board behind it is one color.
      const [top, bottom] = await until(`the photo of orientation ${o} on the board`, async () => {
        const t = await gray(k * 0.25 + 0.125, 0.2);
        const b = await gray(k * 0.25 + 0.125, 0.8);
        return t !== null && b !== null && Math.abs(t - b) > 100 ? ([t, b] as [number, number]) : null;
      });
      const lightOnTop = o === 5 || o === 6;
      assert.ok(lightOnTop ? top > 180 && bottom < 80 : top < 80 && bottom > 180, `orientation ${o}: top ${top}, bottom ${bottom}`);
    }
    assert.deepEqual(elsewhere(browser.requests, served!.origin), []);
    assert.deepEqual(browser.problems, []);
  } finally {
    await browser.stop();
  }
});
