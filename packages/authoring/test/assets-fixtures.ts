/**
 * What the tests of pictures in drafts share: pictures made byte by byte by
 * the tests of core (none is copied from anywhere), apps that show them,
 * the check that a draft's file read back from disk alone is the whole app,
 * and a search for a picture's base64 in anything the tools give out.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { check, digest, digestBytesSync, encodeBase64, splitAssets } from '@openappdefinition/core';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { gif, jpeg, png, pngOfLength, webpLossless } from '../../core/test/pictures.ts';
import { counter } from './drafts-fixtures.ts';

export { gif, jpeg, png, pngOfLength, webpLossless };

const registry = await loadRegistryFromDirectory(CORE_CATALOG_DIRECTORY);

/** A counter that shows each named asset in a `core:image` above its count; the assets themselves are not in it. */
export function showing(names: readonly string[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  const app = counter(extra) as { surfaces: { visual: { views: { home: { body: { children: unknown[] } } } } } };
  const images = names.map((n) => ({ control: 'core:image', props: { source: `asset:${n}`, alt: `The picture ${n}` } }));
  app.surfaces.visual.views.home.body.children.unshift(...images);
  return app as unknown as Record<string, unknown>;
}

/** An entry that carries a picture. */
export function carried(bytes: Uint8Array, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const p = splitAssets({ assets: { x: { type: typeOf(bytes), digest: digestBytesSync(bytes), data: encodeBase64(bytes) } } });
  assert.deepEqual(p.problems, []);
  return { type: typeOf(bytes), digest: digestBytesSync(bytes), data: encodeBase64(bytes), ...extra };
}

/** The media type of a picture made here. */
export function typeOf(bytes: Uint8Array): string {
  if (bytes[0] === 0x89) return 'image/png';
  if (bytes[0] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x47) return 'image/gif';
  return 'image/webp';
}

/** A counter that shows and carries each picture, by name. */
export function carrying(pictures: Record<string, Uint8Array>): Record<string, unknown> {
  const app = showing(Object.keys(pictures));
  app['assets'] = Object.fromEntries(Object.entries(pictures).map(([n, b]) => [n, carried(b)]));
  return app;
}

/**
 * The file of a draft, read back from disk alone: it holds the picture of
 * every asset named in `withPictures`, `assets` is its last member, its
 * pictures keep the rules, it passes its checks, and its digest is `digest`
 * when one is given. Gives the file's definition.
 */
export async function fileIsWholeApp(folder: string, name: string, withPictures: readonly string[], expectDigest?: string): Promise<Record<string, unknown>> {
  const value = JSON.parse(readFileSync(join(folder, name, 'app.oad.json'), 'utf8')) as Record<string, unknown>;
  const assets = (value['assets'] ?? {}) as Record<string, Record<string, unknown>>;
  for (const n of withPictures) assert.equal(typeof assets[n]?.['data'], 'string', `the file carries the picture of ${n}`);
  if (Object.hasOwn(value, 'assets')) assert.equal(Object.keys(value).at(-1), 'assets', 'assets is the last member of the file');
  assert.deepEqual(splitAssets(value).problems, []);
  const errors = check(value, registry).diagnostics.filter((d) => d.severity === 'error');
  assert.deepEqual(errors, [], 'the file passes its checks');
  if (expectDigest !== undefined) assert.equal(await digest(value), expectDigest);
  return value;
}

/**
 * Whether `text` holds a run of the base64 of any of `pictures`: 48
 * characters from the middle of its base64, and from its start, which are
 * the same whatever comes before.
 */
export function holdsPicture(text: string, pictures: readonly Uint8Array[]): boolean {
  for (const bytes of pictures) {
    const b64 = encodeBase64(bytes);
    const mid = Math.floor(b64.length / 8) * 4;
    for (const run of [b64.slice(0, 48), b64.slice(mid, mid + 48)]) if (run.length === 48 && text.includes(run)) return true;
  }
  return false;
}

/** Every file under `dir`, with its path, except those `skip` names. */
export function filesUnder(dir: string, skip: (path: string) => boolean = () => false): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (skip(p)) continue;
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(dir);
  return out;
}

/** The digest of a definition as read_app prints it: the JSON after its first line. */
export async function digestOfRead(text: string): Promise<string> {
  return digest(JSON.parse(text.slice(text.indexOf('\n') + 1)));
}
