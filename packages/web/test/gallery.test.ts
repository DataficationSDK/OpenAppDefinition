/**
 * The gallery runs each example with the providers of the providers
 * package, so the example shows its sample's data: records given under
 * `$records`, people under `$people` and starting data under `$demo`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from '@openappdefinition/grants';
import { Host, ManualClock, MemoryStorage } from '@openappdefinition/runtime';
import type { App, Approver } from '@openappdefinition/runtime';
import { createSession, renderText } from '@openappdefinition/view';
import type { LocalSession } from '@openappdefinition/view';
import { webControls } from '../src/index.ts';
import { PRICED, galleryProviders } from '../gallery/gallery-providers.ts';
import { example, linked, registry } from './helpers.ts';
import { allNodes } from './paint-helpers.ts';

const approveAll: Approver = {
  async decide(requests) {
    return Object.fromEntries(requests.map((r) => [r.key, {}]));
  },
};

/** An example opened as the gallery opens it, for `person`, with the text of its first screen once it is at rest. */
async function opened(name: string, person: Principal): Promise<{ app: App; session: LocalSession; text: () => Promise<string>; close: () => Promise<void> }> {
  const reg = registry();
  const { definition, sample } = example(name);
  // A clock of the test's own, so that nothing the app or a provider sets to run later keeps the test running.
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const set = galleryProviders(linked(definition, reg), sample, { people: [{ id: person.id, name: person.name ?? person.id }], clock });
  const host = new Host({ registry: reg, providers: set.providers, approver: approveAll, controls: webControls, isHostReference: set.isHostReference, clock, storage: new MemoryStorage() });
  const loaded = await host.load(definition, { principal: person, instance: 'gallery' });
  if (!loaded.ok) throw new Error(`${name} did not open: ${loaded.error.message}`);
  const app = loaded.app;
  await app.open('visual');
  const session = createSession(app, { controls: webControls, registry: reg });
  const text = async (): Promise<string> => {
    await app.settled();
    await session.settled();
    return renderText(session.current());
  };
  return {
    app,
    session,
    text,
    close: async () => {
      await session.dispose();
      await app.dispose();
    },
  };
}

const alice: Principal = { id: 'alice', kind: 'person', name: 'Alice Moreau', roles: [], onBehalfOf: null };

test('a sample with $records: the support dashboard lists the tickets of its sample', async () => {
  const { text, close } = await opened('support-dashboard', alice);
  try {
    const t = await text();
    const rows = /grid \(table\) "[^"]*" (\d+) row\(s\)/.exec(t);
    assert.ok(rows !== null && Number(rows[1]) > 0, t.slice(0, 3000));
    assert.match(t, /"Need to change account owner"/);
  } finally {
    await close();
  }
});

test('a sample with $demo: the expense agent reads the policy of its sample\'s claims service and says when to file by', async () => {
  const { text, close } = await opened('expense-agent', alice);
  try {
    const t = await text();
    // The date comes from the policy's days to file within; without the policy the app says it is not known.
    assert.match(t, /group \(stat\) "File by" value "[A-Z][a-z]{2} \d{1,2}, \d{4}"/, t.slice(0, 3000));
  } finally {
    await close();
  }
});

test('a sample with $people: a purchase request over the limit goes to the manager the sample\'s directory names', async () => {
  const sam: Principal = { id: 'u-0388', kind: 'person', name: 'Sam Ortiz', roles: [], onBehalfOf: null };
  const { app, session, text, close } = await opened('purchase-approval', sam);
  try {
    const r = await app.invoke('requestPurchase', { title: 'Standing desk', amount: 900, vendor: 'Desk Co', category: 'equipment', description: 'For the new hire.', submitNow: true }, { surface: 'visual' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(await text(), /row: "Standing desk" \| \(note \(badge\) "With your manager" info\)/);
    // Opened as a person opens it, by selecting its row: the request says which manager the directory gave for Sam.
    const current = session.current();
    const table = allNodes(current.views[0]!.root).find((n) => n.control?.endsWith(':table') === true && n.accessibility.label === 'Your purchase requests')!;
    assert.equal((await session.event(table.key, 'select', { index: 0 })).ok, true);
    const t = await text();
    assert.match(t, /Marisol Vega/, t.slice(0, 4000));
  } finally {
    await close();
  }
});

test('the gallery gives the files provider its pricing, so the sheet shows how a paid service is disclosed', () => {
  const reg = registry();
  const { definition, sample } = example('support-dashboard-premium');
  const set = galleryProviders(linked(definition, reg), sample);
  const files = set.providers.filter((p) => PRICED[p.contract] !== undefined);
  assert.ok(files.length > 0);
  for (const p of files) assert.deepEqual(p.pricing, PRICED[p.contract]);
});
