/**
 * A picture's bytes are in a draft's file and among the kept pictures, and
 * nowhere else: no message the server sends, in text or in structured
 * content, for a client that is shown apps and one that is not, no line of
 * the record of calls, and no other file the tools write holds a run of a
 * picture's base64, with pictures near the largest allowed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { FLOOR_ASSET_BYTES, encodeBase64 } from '@openappdefinition/core';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { carrying, fileIsWholeApp, filesUnder, holdsPicture, pngOfLength, showing } from './assets-fixtures.ts';

for (const shown of [true, false]) {
  test(`no message${shown ? ' to a client shown apps' : ''}, record of calls or other file holds a picture`, async (t) => {
    const c = await connectedWith(t, shown ? DRAWS_SCREENS : {}, { recordCalls: true, ...(shown ? {} : { screen: false }) });
    const big = pngOfLength(FLOOR_ASSET_BYTES - 16, 64, 48);
    const second = pngOfLength(FLOOR_ASSET_BYTES - 32, 48, 64);
    const third = pngOfLength(300_000, 10, 10);
    const pictures = [big, second, third];
    const file = join(c.root, 'shop.oad.json');
    writeFileSync(file, JSON.stringify(carrying({ hero: big })));
    const calls: [string, Record<string, unknown>][] = [
      ['import_app', { path: file, intent: 'Open the shop' }],
      ['add_asset', { name: 'shop', asset: 'side', data: encodeBase64(second) }],
      ['change_app', { name: 'shop', patch: [{ op: 'replace', path: '/surfaces', value: showing(['hero', 'side'])['surfaces'] }], intent: 'Show both' }],
      ['add_asset', { name: 'shop', asset: 'side', data: encodeBase64(third), replace: true, credit: 'Made here' }],
      ['undo_change', { name: 'shop' }],
      ['read_app', { name: 'shop' }],
      ['read_app', { name: 'shop', pointer: '/assets/hero' }],
      ['look_at_app', { name: 'shop' }],
      ['list_apps', {}],
      ['open_app', { name: 'shop' }],
    ];
    for (const [tool, args] of calls) {
      const r = await c.client.callTool({ name: tool, arguments: args });
      const out = JSON.stringify(r);
      assert.equal(holdsPicture(out, pictures), false, `${tool} holds no picture`);
      if (tool !== 'open_app') assert.notEqual(r.isError, true, `${tool}: ${out.slice(0, 2000)}`);
      if (shown && ['import_app', 'change_app', 'undo_change', 'add_asset'].includes(tool)) assert.notEqual(r.structuredContent, undefined, `${tool} carries the screen`);
    }
    for (const message of c.sent) assert.equal(holdsPicture(message, pictures), false, 'no message the server sent holds a picture');
    await fileIsWholeApp(c.folder, 'shop', ['hero', 'side']);
    // The search finds a picture where one is.
    assert.equal(holdsPicture(readFileSync(join(c.folder, 'shop', 'app.oad.json'), 'utf8'), [big]), true);
    // The definition the page tools give out is without the pictures, and its digest is of that text.
    const document = await c.served.drafts.documentFile('shop');
    assert.ok(document.ok);
    assert.equal(holdsPicture(document.text, pictures), false);
    assert.match(document.text, /"assets": \{/);
    await c.served.close();
    const others = filesUnder(c.folder, (p) => p.endsWith(`${sep}app.oad.json`) || p.includes(`${sep}.pictures`));
    assert.ok(others.some((p) => p.endsWith('.calls.jsonl')), 'the record of calls was written');
    assert.ok(others.some((p) => p.endsWith('app.oad.history.json')));
    for (const p of others) assert.equal(holdsPicture(readFileSync(p, 'latin1'), pictures), false, p);
  });
}
