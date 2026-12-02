/**
 * The largest definition the host takes is one of its limits: 16 MiB as
 * compact JSON by default, settable as `limits.definitionBytes` like the
 * others. Its file may hold the definition written with indentation and the
 * pictures it carries. A definition past the limit is refused in words that
 * say its size and the limit that is set.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, FLOOR_ASSET_DATA_CHARS, FLOOR_ASSETS_DATA_CHARS, FLOOR_DEFINITION_BYTES, definitionSize, makeAssetEntry } from '@openappdefinition/core';
import { DEFAULT_DEFINITION_BYTES, DEFAULT_LIMITS, HostError, definitionFileBytes, loadSource, runApp } from '../src/index.ts';
import { counterDefinition, tempDir } from './helpers.ts';
import { pngOfLength } from '../../core/test/pictures.ts';

const MiB = 1024 * 1024;

/** A counter of exactly `bytes` bytes as compact JSON, written with two-space indentation. */
function counterOf(dir: string, bytes: number, extra: Record<string, unknown> = {}): string {
  const app = counterDefinition({ meta: { name: 'Counter', description: '' }, ...extra });
  (app['meta'] as { description: string }).description = 'd'.repeat(bytes - Buffer.byteLength(JSON.stringify(app), 'utf8'));
  const path = join(dir, `counter-${bytes}.oad.json`);
  writeFileSync(path, JSON.stringify(app, null, 2));
  return path;
}

test('by default the host takes a definition of 16 MiB as compact JSON, and reads a file with room for it and for the copies it carries, each three times as large with 3 MiB for pictures', () => {
  assert.equal(DEFAULT_DEFINITION_BYTES, 16 * MiB);
  assert.equal(DEFAULT_LIMITS.definitionBytes, 16 * MiB);
  assert.equal(definitionFileBytes(2_621_440), 2 * (3 * 2_621_440 + 3 * MiB));
});

test('set lower, the host runs a definition of the limit and refuses one byte more with its size and the limit; a file past the file bound is not read', async (t) => {
  const dir = tempDir(t);
  const limits = { definitionBytes: 64 * 1024 };
  const running = await runApp({ definition: counterOf(dir, 64 * 1024), data: join(dir, 'data'), limits, log: () => {} });
  t.after(() => running.close());
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+\//);
  const over = await runApp({ definition: counterOf(dir, 64 * 1024 + 1), data: join(dir, 'data-2'), limits, log: () => {} }).catch((e: unknown) => e);
  assert.ok(over instanceof HostError);
  assert.equal(over.code, 'host.definition');
  assert.match(over.message, /^The definition file .*counter-65537\.oad\.json is 64\.1 KB as compact JSON, more than the 64 KB this host takes\.$/);
  // A file larger than the limit allows for indentation, pictures and carried copies is refused before it is read.
  const huge = join(dir, 'huge.oad.json');
  writeFileSync(huge, ' '.repeat(definitionFileBytes(64 * 1024) + 1));
  const unread = await loadSource({ definition: huge, data: join(dir, 'data-3') }, { definitionBytes: 64 * 1024 }).catch((e: unknown) => e);
  assert.ok(unread instanceof HostError);
  assert.match(unread.message, /^The definition file .*huge\.oad\.json is 6\.4 MB, more than the 6\.3 MB this host reads\.$/);
});

test('set higher than the default, the host takes a definition past 16 MiB', async (t) => {
  const dir = tempDir(t);
  const path = counterOf(dir, 16 * MiB + 1);
  const refused = await loadSource({ definition: path, data: join(dir, 'data') }).catch((e: unknown) => e);
  assert.ok(refused instanceof HostError);
  assert.match(refused.message, /is 16\.1 MB as compact JSON, more than the 16 MB this host takes\.$/);
  const taken = await loadSource({ definition: path, data: join(dir, 'data') }, { definitionBytes: 17 * MiB });
  assert.equal(taken.definition.id, 'com.example.hostcounter');
});

test('a file of an app at the floor, 2.5 MiB as compact JSON without the data of its pictures, written with indentation, with 2.5 MiB of pictures, is read and taken by the default host', async (t) => {
  const dir = tempDir(t);
  const third = ((FLOOR_ASSETS_DATA_CHARS - 2 * FLOOR_ASSET_DATA_CHARS) / 4) * 3;
  const pictures = [pngOfLength(FLOOR_ASSET_BYTES, 2, 2), pngOfLength(FLOOR_ASSET_BYTES, 3, 2), pngOfLength(third)];
  const entries = pictures.map((bytes) => {
    const made = makeAssetEntry(bytes, { withData: true });
    if (!made.ok) throw new Error(made.message);
    return made.entry;
  });
  const assets = Object.fromEntries(entries.map((e, i) => [`picture${i}`, e]));
  // The description fills the definition to the floor as every host measures it: without the data of its pictures.
  const app = counterDefinition({ meta: { name: 'Counter', description: '' }, assets });
  (app['meta'] as { description: string }).description = 'd'.repeat(FLOOR_DEFINITION_BYTES - definitionSize(app));
  assert.equal(definitionSize(app), FLOOR_DEFINITION_BYTES);
  const path = join(dir, 'floor.oad.json');
  writeFileSync(path, JSON.stringify(app, null, 2));
  const taken = await loadSource({ definition: path, data: join(dir, 'data') });
  assert.equal(taken.assetBytes.size, 3);
  assert.equal(Object.hasOwn(taken.definition.assets!['picture0']!, 'data'), false);
});
