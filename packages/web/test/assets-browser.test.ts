/**
 * The pictures an app carries, shown by the host that runs in a page, in
 * headless Chrome: a `core:image` and a canvas (a picture of its scene and one
 * of its symbols) really paint, an app and its part each show their own
 * picture of the same name, a picture held elsewhere is shown through an
 * asset source, one with no bytes shows its alternative, and the page asks
 * nothing of anyone but the server it came from. Runs only when OAD_CHROME
 * holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { pkg, repo } from './helpers.ts';
import { Browser, CHROME, SKIP, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { coreCatalogs } from './keys-follow-fixture.ts';
import { BLUE, GREEN, PICTURE_PROBES, RED, near, pictureApps } from './assets-fixture.ts';

function entry(): string {
  const src = (p: string) => JSON.stringify(join(repo, p));
  return `
import { mountLocalApp, webControls } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
import { Host } from ${src('packages/runtime/src/index.ts')};
import { MemoryRegistry } from ${src('packages/core/src/index.ts')};
const CATALOGS = ${JSON.stringify(coreCatalogs())};
window.__open = async (definitions, elsewhere) => {
  const registry = new MemoryRegistry();
  for (const c of CATALOGS) registry.tryAdd(c);
  for (const d of definitions.slice(1)) registry.tryAdd(d);
  const approver = { async decide(requests) { const out = {}; for (const r of requests) out[[...r.part, r.name].join('.')] = {}; return out; } };
  const host = new Host({ registry, approver, controls: webControls, maxUnattended: 0 });
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const assetSource = { get: async (digest) => (Object.hasOwn(elsewhere, digest) ? { type: 'image/png', bytes: bytes(elsewhere[digest]) } : undefined) };
  const mounted = await mountLocalApp(document.getElementById('stage'), { host, registry, definition: definitions[0], assetSource, load: { principal: { id: 'pat', kind: 'person', name: 'Pat', roles: [], onBehalfOf: null }, instance: 'pictures' }, activationDelayMs: 0, mode: 'light' });
  return mounted.loaded.ok ? 'open' : mounted.loaded.error.message;
};
${PICTURE_PROBES}
`;
}

let dir = '';
let served: Served | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-assets-'));
  writeFileSync(join(dir, 'entry.js'), entry());
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  served = await serve(dir, '/', { '/page/': { body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pictures</title></head><body><div id="stage"></div><script type="module" src="/page.js"></script></body></html>' } });
});

after(async () => {
  await served?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the page host paints the pictures an app and its part carry, from their own definitions', { skip: SKIP, timeout: 120_000 }, async () => {
  const browser = await Browser.start(CHROME!, 1280, 2400);
  try {
    await browser.send('Page.navigate', { url: `${served!.origin}/page/` });
    await until('the page script', async () => (await browser.value('typeof window.__open === "function"').catch(() => false)) === true);
    const apps = pictureApps();
    assert.equal(await browser.value(`window.__open(${JSON.stringify([apps.parent, apps.kid])}, ${JSON.stringify(apps.elsewhere)})`), 'open');
    type Shown = { alt: string; width: number; height: number; complete: boolean; scheme: string };
    const images = await until('the pictures to load', async () => {
      const list = (await browser.value('window.__images()')) as Shown[];
      return list.length === 3 && list.every((i) => i.complete && i.width > 0) ? list : null;
    });
    assert.deepEqual(
      images.map((i) => [i.alt, i.width, i.height, i.scheme]),
      [
        ['Own logo', 6, 4, 'blob'],
        ['Far picture', 7, 5, 'blob'],
        ['Part logo', 5, 3, 'blob'],
      ],
    );
    assert.deepEqual(await browser.value('window.__alts()'), ['No bytes']);
    const pixel = async (label: string, fx: number, fy: number, rgb: readonly number[]) => until(`${label} at ${fx},${fy}`, async () => (near((await browser.value(`window.__pixel(${JSON.stringify(label)}, ${fx}, ${fy})`)) as number[] | null, rgb) ? true : null));
    await pixel('Own board', 0.25, 0.5, RED);
    await pixel('Own board', 0.75, 0.5, GREEN);
    await pixel('Part board', 0.25, 0.5, BLUE);
    await pixel('Part board', 0.75, 0.5, BLUE);
    assert.deepEqual(elsewhere(browser.requests, served!.origin), []);
    assert.deepEqual(browser.problems, []);
  } finally {
    await browser.stop();
  }
});
