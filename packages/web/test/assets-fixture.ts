/**
 * An app and a part that carry pictures, for the tests that show them in a
 * real browser: the page host here and the desktop host's page. Every picture
 * is made by the code of `pictures.ts`; none is copied.
 */
import { encodeBase64, makeAssetEntry } from '@openappdefinition/core';
import type { AssetEntry } from '@openappdefinition/core';
import { gif, png } from '../../core/test/pictures.ts';

export const RED: [number, number, number] = [220, 30, 30];
export const GREEN: [number, number, number] = [30, 170, 60];
export const BLUE: [number, number, number] = [30, 60, 220];
export const AMBER: [number, number, number] = [240, 170, 20];

function entry(bytes: Uint8Array, withData: boolean): AssetEntry {
  const made = makeAssetEntry(bytes, { withData });
  if (!made.ok) throw new Error(made.message);
  return made.entry;
}

export interface PictureApps {
  /** The app: `logo` (red, 6 by 4) and `sym` (green) carried, `far` (amber, 7 by 5) without data, `none` without bytes anywhere. */
  parent: Record<string, unknown>;
  /** Its part: its own `logo` (blue GIF, 5 by 3) carried, drawn by an image, its canvas's scene and a symbol of that canvas. */
  kid: Record<string, unknown>;
  /** The bytes of `far`, by digest, as base64: what a host holds elsewhere. */
  elsewhere: Record<string, string>;
}

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

export function pictureApps(): PictureApps {
  const far = png(7, 5, AMBER);
  const farEntry = entry(far, false);
  const parent = {
    oad: '0.2',
    id: 'com.example.pictures',
    version: '1.0.0',
    meta: { name: 'Pictures', description: 'Shows the pictures it carries.' },
    uses: { catalogs: { core: CORE }, definitions: { kid: { id: 'com.example.pictures.part', version: '^1.0.0' } } },
    parts: { kid: { definition: 'kid' } },
    assets: { logo: entry(png(6, 4, RED), true), sym: entry(png(8, 8, GREEN), true), far: farEntry, none: entry(png(2, 2, [9, 9, 9]), false) },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Home',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:image', props: { source: 'asset:logo', alt: 'Own logo', size: 'small' } },
                { control: 'core:image', props: { source: 'asset:far', alt: 'Far picture', size: 'small' } },
                { control: 'core:image', props: { source: 'asset:none', alt: 'No bytes', size: 'small' } },
                {
                  control: 'core:canvas',
                  props: {
                    label: 'Own board',
                    aspect: 2,
                    scene: [
                      { kind: 'image', x: 0, y: 0, width: 0.5, height: 1, source: 'asset:logo' },
                      { kind: 'use', symbol: 'tile', x: 0.5, y: 0 },
                    ],
                    symbols: { tile: [{ kind: 'image', x: 0, y: 0, width: 0.5, height: 0.5, source: 'asset:sym' }] },
                  },
                },
                { part: 'kid', view: 'home' },
              ],
            },
          },
        },
      },
    },
  };
  const kid = {
    oad: '0.2',
    id: 'com.example.pictures.part',
    version: '1.0.0',
    meta: { name: 'Picture part', description: 'Shows its own logo.' },
    uses: { catalogs: { core: CORE } },
    assets: { logo: entry(gif(5, 3, BLUE), true) },
    exports: { views: ['home'] },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Part',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:image', props: { source: 'asset:logo', alt: 'Part logo', size: 'small' } },
                {
                  control: 'core:canvas',
                  props: {
                    label: 'Part board',
                    aspect: 2,
                    scene: [
                      { kind: 'image', x: 0, y: 0, width: 0.5, height: 1, source: 'asset:logo' },
                      { kind: 'use', symbol: 'mark', x: 0.5, y: 0 },
                    ],
                    symbols: { mark: [{ kind: 'image', x: 0, y: 0, width: 0.5, height: 0.5, source: 'asset:logo' }] },
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
  return { parent, kid, elsewhere: { [farEntry.digest]: encodeBase64(far) } };
}

/**
 * What the tests read in the page, through shadow roots: `__images()` the
 * shown pictures with their natural size, `__alts()` the alternatives shown in
 * place of a picture, and `__pixel(label, fx, fy)` the color at a fraction of
 * the canvas whose label is given.
 */
export const PICTURE_PROBES = `(() => {
  const all = () => { const out = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { out.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return out; };
  window.__images = () => all().filter((e) => e.tagName === 'IMG' && e.alt !== '').map((i) => ({ alt: i.alt, width: i.naturalWidth, height: i.naturalHeight, complete: i.complete, scheme: i.src.split(':')[0] }));
  window.__alts = () => all().filter((e) => e.classList && e.classList.contains('oad-c-image-alt') && !e.hidden).map((e) => e.textContent);
  window.__pixel = (label, fx, fy) => {
    const holder = all().find((e) => e.getAttribute && (e.getAttribute('aria-label') || '').includes(label) && (e.tagName === 'CANVAS' || e.querySelector('canvas')));
    const c = holder && (holder.tagName === 'CANVAS' ? holder : holder.querySelector('canvas'));
    if (!c || c.width === 0) return null;
    const d = c.getContext('2d').getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  };
})();`;

/** Whether a pixel is the color, give or take a little for color management. */
export function near(pixel: readonly number[] | null, rgb: readonly number[]): boolean {
  return pixel !== null && pixel[3] === 255 && rgb.every((v, i) => Math.abs(pixel[i]! - v) <= 6);
}
