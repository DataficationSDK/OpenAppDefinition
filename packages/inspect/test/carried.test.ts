import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryRegistry, link, makeAssetEntry } from '@openappdefinition/core';
import type { Definition, Linked } from '@openappdefinition/core';
import { explain, explainChange, renderChange, renderExplanation } from '../src/index.ts';
import { registry } from './load.ts';

/**
 * Parts and design systems that come with the file (core section 4): the
 * explanation says they are carried in the file, and comparing two versions
 * leaves `included` out as it leaves out the bytes of pictures.
 */

type Doc = Record<string, unknown>;

function savings(description = 'Tracks a savings goal.', extra: Doc = {}): Doc {
  return {
    oad: '0.2', id: 'com.example.savings', version: '1.0.0', meta: { name: 'Savings', description },
    state: { saved: { type: 'number', initial: 0 } }, exports: { state: ['saved'] }, ...extra,
  };
}

function trip(): Doc {
  return {
    oad: '0.2', id: 'com.example.trip', version: '1.0.0', meta: { name: 'Trip', description: 'Plans a trip.' },
    uses: { definitions: { savings: { id: 'com.example.savings', version: '^1.0.0' } } },
    parts: { savings: { definition: 'savings' } },
  };
}

async function look(): Promise<Doc> {
  const reg = await registry();
  const base = reg.design('org.openappdefinition.design.default', '^0.2.0') as unknown as Doc;
  return { ...base, id: 'com.example.look', version: '1.0.0', meta: { name: 'Look', description: 'A design system.' } };
}

/** The app, with what it carries; the design system is named when `design` is true. */
function app(included: Doc[] | undefined, design = false): Doc {
  return JSON.parse(JSON.stringify({
    oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app with a trip.' },
    uses: { definitions: { trip: { id: 'com.example.trip', version: '^1.0.0' } }, ...(design ? { design: { id: 'com.example.look', version: '^1.0.0' } } : {}) },
    parts: { trip: { definition: 'trip' } },
    ...(included === undefined ? {} : { included }),
  })) as Doc;
}

async function linkIn(doc: Doc, found: Doc[] = []): Promise<Linked> {
  const reg = new MemoryRegistry();
  for (const d of (await registry()).documents()) reg.tryAdd(d);
  for (const d of found) reg.add(JSON.parse(JSON.stringify(d)) as never);
  const { linked } = link(doc as unknown as Definition, reg);
  assert.ok(linked !== undefined);
  return linked;
}

test('the explanation says which parts and which design system are carried in the file, and never prints a copy', async () => {
  const carried = renderExplanation(explain(await linkIn(app([savings(), trip(), await look()], true))), 'text');
  assert.match(carried, /^- Carried in the file: the included app trip and its design system “com\.example\.look”\. What they are called is what the file says, not something the host vouches for\.$/m);
  assert.match(carried, /^ {4}- Found version “1\.0\.0”, carried in the file, named “Trip”\.$/m);
  assert.match(carried, /^ {4}- It includes further apps: savings \(carried in the file\)\.$/m);
  // What the carried copies say is not printed: the savings goal's description is not read out.
  assert.doesNotMatch(carried, /Tracks a savings goal/);

  const found = renderExplanation(explain(await linkIn(app(undefined, true), [savings(), trip(), await look()])), 'text');
  assert.doesNotMatch(found, /carried in the file|Carried in the file/i);
  assert.match(found, /^ {4}- Found version “1\.0\.0”, named “Trip”\.$/m);
  assert.match(found, /^ {4}- It includes further apps: savings\.$/m);

  // Only the design system carried: one thing, said in the singular.
  const lookOnly = renderExplanation(explain(await linkIn(app([await look()], true), [savings(), trip()])), 'text');
  assert.match(lookOnly, /^- Carried in the file: its design system “com\.example\.look”\. What it is called is what the file says, not something the host vouches for\.$/m);
});

test('comparing two versions leaves included out: the same part carried or found is no change', async () => {
  const foundLinked = await linkIn(app(undefined), [savings(), trip()]);
  const carriedLinked = await linkIn(app([savings(), trip()]));
  for (const [before, after] of [[foundLinked, carriedLinked], [carriedLinked, foundLinked]] as const) {
    const result = explainChange(before, after);
    assert.equal(result.permissions.length, 0);
    assert.deepEqual(result.changes.map((c) => renderChange({ ...result, permissions: [], changes: [c] })), []);
  }
  // A copy that nothing reaches differs: still no change.
  const spare = await linkIn(app([savings(), trip(), { ...savings(), id: 'com.example.spare' }]));
  const result = explainChange(carriedLinked, spare);
  assert.equal(result.permissions.length + result.changes.length, 0);
});

test('a part that is found with copies of its own, or with the bytes of its pictures, compares as the same part', async () => {
  const picture = (makeAssetEntry(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 15, 4, 0, 9, 251, 3, 253, 227, 85, 242, 156, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]), { withData: true }) as unknown as { entry: Doc }).entry;
  const bare = { ...picture };
  delete bare['data'];
  const withBytes = { ...trip(), assets: { logo: picture }, included: [savings()] };
  const without = { ...trip(), assets: { logo: bare } };
  const result = explainChange(await linkIn(app(undefined), [savings(), without]), await linkIn(app(undefined), [savings(), withBytes]));
  assert.equal(result.permissions.length + result.changes.length, 0);
});

test('a carried copy of a part with other content is a change of that part, also below a part that stayed the same', async () => {
  const before = await linkIn(app([savings(), trip()]));
  const tripWithNote = { ...trip(), meta: { name: 'Trip', description: 'Plans a trip and saves for it.' } };
  const direct = renderChange(explainChange(before, await linkIn(app([savings(), tripWithNote]))));
  assert.match(direct, /The included app trip resolves to a different definition\./);

  // Only the savings goal inside the trip changed: the trip itself is the same, and the change is said within it.
  const goal = savings('Tracks a savings goal.', { state: { saved: { type: 'number', initial: 0 }, goal: { type: 'number', initial: 100 } } });
  const below = renderChange(explainChange(before, await linkIn(app([goal, trip()]))));
  assert.doesNotMatch(below, /The included app trip resolves to a different definition/);
  assert.match(below, /In the included app trip: the included app savings resolves to a different definition\./);
});
