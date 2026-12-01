/**
 * Pictures an app carries (`assets`): the gate decides `asset:<name>` from the
 * definition of the node that draws it, and what an app keeps and gives out
 * holds no picture bytes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestSync, makeAssetEntry } from '@openappdefinition/core';
import type { AssetEntry, Definition } from '@openappdefinition/core';
import { GrantStore } from '@openappdefinition/grants';
import { alice, def, loadOk, makeHost, testRegistry } from './helpers.ts';
import { png } from '../../core/test/pictures.ts';

function entry(rgb: [number, number, number], withData = true): AssetEntry {
  const made = makeAssetEntry(png(3, 2, rgb), { withData });
  if (!made.ok) throw new Error(made.message);
  return made.entry;
}

/** A part with its own `logo` and `badge`, and a parent with another `logo` and a `banner`. */
function family(withData = true): { parent: Definition; kid: Definition } {
  const kid = def({ assets: { logo: entry([10, 200, 10], withData), badge: entry([10, 10, 200], withData) } }, 'com.example.kid');
  const parent = def({
    uses: { catalogs: (def({}) as unknown as { uses: { catalogs: unknown } }).uses.catalogs, definitions: { kid: { id: 'com.example.kid', version: '^1.0.0' } } },
    parts: { kid: { definition: 'kid' } },
    assets: { logo: entry([200, 10, 10], withData), banner: entry([200, 200, 10], withData) },
  });
  return { parent, kid };
}

/** An audit record as these tests read it. */
interface Logged {
  kind: string;
  data?: unknown;
  error?: { code: string; message: string };
}

function hasDataMember(value: unknown, seen = new Set<unknown>()): boolean {
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some((v) => hasDataMember(v, seen));
  const assets = (value as Record<string, unknown>)['assets'];
  if (assets !== null && typeof assets === 'object') {
    for (const e of Object.values(assets as Record<string, unknown>)) if (e !== null && typeof e === 'object' && Object.hasOwn(e, 'data')) return true;
  }
  return Object.values(value as Record<string, unknown>).some((v) => hasDataMember(v, seen));
}

test('the gate allows an asset of the drawing node\'s own definition and refuses any other name', async () => {
  const { parent, kid } = family();
  const asked: string[] = [];
  const { host } = makeHost({ registry: testRegistry([kid]), isHostReference: (v) => (asked.push(v), true) });
  const app = await loadOk(host, parent);
  const part = app.parts['kid']!;
  assert.equal(app.egress('asset:logo').allowed, true);
  assert.equal(app.egress('asset:banner').allowed, true);
  assert.equal(part.egress('asset:logo').allowed, true);
  assert.equal(part.egress('asset:badge').allowed, true);
  // A part never sees its parent's pictures, and a parent never sees its part's.
  const refusedInPart = part.egress('asset:banner');
  assert.deepEqual({ allowed: refusedInPart.allowed, code: refusedInPart.code }, { allowed: false, code: 'egress.denied' });
  assert.equal(app.egress('asset:badge').allowed, false);
  assert.equal(app.egress('asset:nothing').allowed, false);
  // Text after `asset:` that is not a name refers to no asset and is not offered to the host either.
  assert.equal(app.egress('asset:Not-a-name').allowed, false);
  assert.deepEqual(asked, []);
  const refused = host.audit.get(refusedInPart.record) as unknown as Logged;
  assert.equal(refused.kind, 'egress');
  assert.deepEqual(refused.data, { url: 'asset:banner', part: ['kid'], asset: true });
  assert.equal(refused.error?.code, 'egress.denied');
  assert.match(refused.error!.message, /carries no picture named banner/);
});

test('an allowed asset is recorded with its own mark, without a grant and without asking the host', async () => {
  const { parent, kid } = family();
  let looked = 0;
  const original = GrantStore.prototype.authorizeEgress;
  GrantStore.prototype.authorizeEgress = function (this: GrantStore, ...args: Parameters<GrantStore['authorizeEgress']>) {
    looked++;
    return original.apply(this, args);
  };
  try {
    let asked = 0;
    const { host } = makeHost({ registry: testRegistry([kid]), isHostReference: () => (asked++, false) });
    const app = await loadOk(host, parent);
    const r = app.parts['kid']!.egress('asset:logo');
    assert.equal(r.allowed, true);
    const record = host.audit.get(r.record) as unknown as Logged;
    assert.equal(record.kind, 'egress');
    assert.deepEqual(record.data, { url: 'asset:logo', part: ['kid'], asset: true });
    assert.equal(record.error, undefined);
    assert.equal(looked, 0);
    assert.equal(asked, 0);
  } finally {
    GrantStore.prototype.authorizeEgress = original;
  }
});

test('a value computed at run time is decided as a literal', async () => {
  const { parent, kid } = family();
  const { host } = makeHost({ registry: testRegistry([kid]) });
  const app = await loadOk(host, { ...parent, state: { pick: { type: 'string', initial: 'banner' } } });
  const value = app.evaluate("='asset:' + state.pick");
  assert.equal(value, 'asset:banner');
  assert.equal(app.egress(value as string).allowed, true);
  assert.equal(app.parts['kid']!.egress(value as string).allowed, false);
});

test('an app loaded with its pictures inside and without them has one identity, and keeps no picture bytes', async () => {
  const withData = family(true);
  const without = family(false);
  assert.equal(digestSync(withData.parent), digestSync(without.parent));
  const { host } = makeHost({ registry: testRegistry([withData.kid]) });
  const first = await loadOk(host, withData.parent, alice, 'one');
  assert.equal(hasDataMember(first.linked), false);
  assert.equal(hasDataMember(first.parts['kid']!.linked), false);
  assert.ok(first.linked.definition.assets?.['logo']?.digest);
  const again = await loadOk(host, without.parent, alice, 'one');
  assert.equal(again.ended, false);
  assert.equal(first.ended, false);
  // No record says the definition the instance runs changed.
  assert.equal(host.audit.query({ kind: 'update' }).filter((r) => (r.data as { check?: unknown } | undefined)?.check === 'definition').length, 0);
  // The definition a caller handed in is left as it was.
  assert.equal(typeof withData.parent.assets?.['logo']?.data, 'string');
});
