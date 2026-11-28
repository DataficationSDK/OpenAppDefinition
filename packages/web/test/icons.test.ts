/** The web host's symbols and the core catalog's icon vocabulary are held together. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ICON_NAMES, hasIcon } from '../src/index.ts';

const repo = join(import.meta.dirname, '..', '..', '..');
const catalog = JSON.parse(readFileSync(join(repo, 'catalogs/core/core.oadcatalog.json'), 'utf8')) as { types: Record<string, { known?: string[] }> };
const known = catalog.types['IconName']?.known ?? [];

test('every name of the icon vocabulary has a symbol in the web host; the host may draw more', () => {
  assert.ok(known.length > 0, 'the core catalog lists the icon vocabulary as the known values of IconName');
  assert.deepEqual(known.filter((name) => !hasIcon(name)), []);
  assert.deepEqual(known.filter((name) => !ICON_NAMES.includes(name)), []);
});

test('the symbols for the sections of an app are in the vocabulary and drawn', () => {
  for (const name of ['chart', 'dashboard', 'list', 'table', 'folder', 'tag', 'inbox', 'money']) {
    assert.ok(known.includes(name), `${name} is a known icon name`);
    assert.ok(hasIcon(name), `${name} is drawn`);
  }
});

test('a name outside the set, and a symbol the host keeps for itself, draw nothing for an app', () => {
  for (const name of ['bell', 'graph', 'external', 'shield', 'app', 'toString', '__proto__', '']) assert.equal(hasIcon(name), false, name);
});
