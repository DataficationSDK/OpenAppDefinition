/**
 * The pictures an app carries, in the desktop host's page in headless
 * Chrome: a `core:image` and a canvas (a picture of its scene and one of its
 * symbols) really paint from the files route, an app and its part each show
 * their own picture of the same name, a picture held elsewhere is shown
 * through the asset source, one with no bytes shows its alternative, and the
 * page asks nothing of anyone but the host. Runs only when OAD_CHROME holds
 * the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { decodeBase64 } from '@openappdefinition/core';
import { runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP, until } from './chrome.ts';
import { BLUE, GREEN, PICTURE_PROBES, RED, near, pictureApps } from '../../web/test/assets-fixture.ts';

test('the desktop host\'s page paints the pictures an app and its part carry, from the host alone', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const apps = pictureApps();
  const dir = tempDir(t);
  const path = writeApp(dir, apps.parent);
  writeApp(dir, apps.kid, 'part');
  const assetSource = { get: (d: string) => (Object.hasOwn(apps.elsewhere, d) ? { type: 'image/png', bytes: decodeBase64(apps.elsewhere[d])! } : undefined) };
  const running = await runApp({ definition: path, data: join(dir, 'data'), sample: false, log: () => {}, assetSource });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 2400, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes('No bytes'));
  await browser.value(PICTURE_PROBES);
  type Shown = { alt: string; width: number; height: number; complete: boolean; scheme: string };
  const images = await until('the pictures to load', async () => {
    const list = (await browser.value('window.__images()')) as Shown[];
    return list.length === 3 && list.every((i) => i.complete && i.width > 0) ? list : null;
  });
  assert.deepEqual(
    images.map((i) => [i.alt, i.width, i.height, i.scheme]),
    [
      ['Own logo', 6, 4, 'http'],
      ['Far picture', 7, 5, 'http'],
      ['Part logo', 5, 3, 'http'],
    ],
  );
  assert.deepEqual(await browser.value('window.__alts()'), ['No bytes']);
  const pixel = async (label: string, fx: number, fy: number, rgb: readonly number[]) => until(`${label} at ${fx},${fy}`, async () => (near((await browser.value(`window.__pixel(${JSON.stringify(label)}, ${fx}, ${fy})`)) as number[] | null, rgb) ? true : null));
  await pixel('Own board', 0.25, 0.5, RED);
  await pixel('Own board', 0.75, 0.5, GREEN);
  await pixel('Part board', 0.25, 0.5, BLUE);
  await pixel('Part board', 0.75, 0.5, BLUE);
  // Everything the page loaded came from the host.
  const origin = new URL(running.url).origin;
  const loaded = (await browser.value('performance.getEntriesByType("resource").map((e) => e.name)')) as string[];
  assert.ok(loaded.some((u) => u.includes('/files/kid/asset%3Alogo')), 'the part\'s picture is asked for under the part');
  assert.deepEqual(loaded.filter((u) => new URL(u).origin !== origin), []);
});
