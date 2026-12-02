import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { fixedText } from '@openappdefinition/core';
import { REDACTED } from '@openappdefinition/grants';
import type { AuditEntry } from '@openappdefinition/grants';
import { explain } from '@openappdefinition/inspect';
import type { Explanation } from '@openappdefinition/inspect';
import { Host, ManualClock } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { auditView, explanationView, reportView } from '../src/index.ts';
import { alice, dom, example, exampleNames, linked, loadFor, registry, sampleProviders } from './helpers.ts';

const d = dom();
after(() => d.close());
const document = d.document;

const approve = (pick: (r: ApprovalRequest) => boolean): Approver => ({
  async decide(requests) {
    const out: Record<string, false | Record<string, never>> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = pick(r) ? {} : false;
    return out;
  },
});

test('the explanation of every example is drawn as headings and lists, with the author’s words quoted', () => {
  const reg = registry();
  for (const name of exampleNames()) {
    const { definition } = example(name);
    const explanation = explain(linked(definition, reg));
    const view = explanationView(explanation, { document });
    assert.equal(view.tagName, 'ARTICLE');
    assert.equal(view.querySelectorAll('h2').length, 1, name);
    assert.equal(view.querySelectorAll('h3').length, explanation.sections.length + 1, name);
    const entries = explanation.sections.reduce((n, s) => n + s.entries.length, 0);
    assert.equal(view.querySelectorAll('article.oad-entry').length, entries, name);
    assert.ok(view.querySelectorAll('ul.oad-lines > li').length > 0);
    const authored = view.querySelectorAll('q[data-source="author"]');
    assert.ok(authored.length > 0, name);
    // A name that refers to the app's table of texts is explained in its default language.
    const appName = fixedText(definition, definition.meta.name, null);
    assert.ok(Array.from(authored).some((q) => q.textContent === appName), `${name}: ${appName}`);
    // No markup was ever parsed from the text.
    assert.equal(view.querySelectorAll('script, img, a, iframe').length, 0);
    for (const h of Array.from(view.querySelectorAll('h3'))) assert.equal(h.querySelectorAll('q').length, 0, `${name}: a section title holds author text`);
  }
});

test('explanation segments are drawn by kind, and hostile text stays text', () => {
  const evil = '<img src=x onerror=alert(1)> **bold** [link](javascript:alert(1))';
  const explanation: Explanation = {
    id: `id${evil}`,
    version: '1.0.0',
    name: [{ type: 'author', text: evil, pointer: '/meta/name' }],
    summary: [{ text: [{ type: 'text', text: 'it holds ' }, { type: 'name', text: 'saved' }, { type: 'literal', text: evil }, { type: 'formula', text: 'a < b' }], topic: 'identity' }],
    sections: [
      {
        id: 'state',
        title: 'What it holds',
        pointer: '/state',
        intro: [{ text: [{ type: 'text', text: 'intro' }] }],
        entries: [{ pointer: '/state/x', kind: 'state', name: 'x', title: [{ type: 'name', text: 'x' }], description: [{ type: 'author', text: evil, pointer: '/state/x/description' }], lines: [{ text: [{ type: 'text', text: 'line' }], children: [{ text: [{ type: 'author', text: evil, pointer: '' }] }] }] }],
      },
    ],
  };
  const view = explanationView(explanation, { document, headingLevel: 1, pointers: true });
  assert.equal(view.querySelectorAll('img, a, strong, script').length, 0);
  assert.equal(view.querySelectorAll('h1').length, 1);
  assert.equal(view.querySelector('code.oad-formula')?.textContent, 'a < b');
  assert.equal(view.querySelector('span.oad-name')?.textContent, 'saved');
  assert.match(view.querySelector('li[data-topic="identity"]')?.textContent ?? '', /^It holds/);
  assert.equal(view.querySelector('q.oad-literal')?.textContent, evil);
  assert.match(view.querySelector('.oad-claim .oad-claim-label')?.textContent ?? '', /describes it as/);
  assert.match(view.textContent ?? '', /\/state\/x/);
  assert.equal(view.querySelector('li[data-topic="identity"]') !== null, true);
});

test('the report lists what is missing first, then degraded, then satisfied', async (t) => {
  const { definition, sample } = example('support-dashboard-premium');
  const reg = registry();
  const host = new Host({
    registry: reg,
    providers: sampleProviders(linked(definition, reg), sample),
    approver: approve((r) => r.required),
    controls: (catalogId) => (catalogId === 'com.example.premium-charts' ? 'none' : 'full'),
  });
  const loaded = await loadFor(t, host, definition, { principal: alice });
  // An optional request is not asked at load, so nothing is missing for this app; one missing item is added to see the order.
  assert.equal(loaded.report.items.some((i) => i.status === 'missing'), false);
  const items = [...loaded.report.items, { kind: 'grant' as const, name: 'chartExport', status: 'missing' as const, note: 'not granted', detail: { required: false } }];
  const view = reportView({ ok: loaded.report.ok, items }, { document });
  const groups = Array.from(view.querySelectorAll('section[data-status]')).map((s) => s.getAttribute('data-status'));
  assert.deepEqual(groups, ['missing', 'degraded', 'satisfied']);
  const missing = view.querySelector('section[data-status="missing"]') as HTMLElement;
  assert.match(missing.textContent ?? '', /chartExport/);
  assert.match(missing.textContent ?? '', /Optional/);
  assert.match(view.querySelector('section[data-status="degraded"]')?.textContent ?? '', /charts:breakdownChart/);
  assert.equal(view.querySelector('section[data-status="satisfied"] details')?.hasAttribute('open'), false);
  assert.match(view.textContent ?? '', /The app can run on this host/);
  assert.match(view.textContent ?? '', /Missing \(1\)/);
  if (loaded.ok) await loaded.app.dispose();
  const failed = reportView({ ok: false, items: [{ kind: 'grant', name: '<b>x</b>', status: 'missing', note: '<script>', detail: { required: true } }] }, { document, expandSatisfied: true });
  assert.match(failed.textContent ?? '', /cannot run/);
  assert.equal(failed.querySelectorAll('b, script').length, 0);
});

test('the audit view shows time, kind, principal, outcome, redaction and the cause chain', async (t) => {
  const { definition, sample } = example('trip-savings');
  const reg = registry();
  // The host and the sample's bank keep one clock, moved by the test: the bank's first deposit after the start arrives 3 seconds in.
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const host = new Host({ registry: reg, providers: sampleProviders(linked(definition, reg), sample, clock), approver: approve(() => true), clock });
  const loaded = await loadFor(t, host, definition, { principal: alice });
  assert.ok(loaded.ok);
  if (!loaded.ok) return;
  await loaded.app.open('visual');
  clock.advance(4000);
  await loaded.app.settled();
  await loaded.app.invoke('setGoal', { amount: 1500 }, { surface: 'visual' });
  const refused = await loaded.app.invoke('noSuchAction', {}, { surface: 'visual' });
  assert.equal(refused.ok, false);
  await loaded.app.settled();
  const records = host.audit.query({});
  let asked: string[] = [];
  const view = auditView(records, { document, why: (id) => {
    asked.push(id);
    return host.audit.why(id);
  } });
  const items = view.querySelectorAll('ul.oad-entries > li');
  assert.equal(items.length, records.length);
  const text = view.textContent ?? '';
  assert.match(text, /UTC/);
  assert.match(text, /Permission given/);
  assert.match(text, /By Alice \(person\), on the visual surface/);
  assert.match(text, /By the app itself/);
  assert.match(text, /Failed: action\.forbidden/);
  assert.ok(view.querySelectorAll('.oad-redacted').length > 0, 'redacted values are marked');
  assert.ok(records.some((r) => JSON.stringify((r as { data?: unknown }).data).includes(REDACTED)));
  // The chain is computed only when asked for, root first.
  assert.equal(asked.length, 0);
  // The newest record that has a cause; the refusal of a person's own call, which may come last, has none.
  const at = records.findLastIndex((r) => (r as AuditEntry).cause !== undefined && (r as AuditEntry).cause !== null);
  assert.ok(at >= 0, 'a record has a cause');
  const last = records[at] as AuditEntry;
  const lastItem = items[at] as HTMLElement;
  const button = lastItem.querySelector('button[aria-expanded]') as HTMLButtonElement;
  assert.ok(button !== null && last.cause !== undefined);
  button.click();
  assert.deepEqual(asked, [last.id]);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  const chain = lastItem.querySelectorAll('ol.oad-chain > li');
  assert.equal(chain.length, host.audit.why(last.id).length);
  assert.match(chain[0]?.textContent ?? '', /Started by/);
  button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal((lastItem.querySelector(`#${button.getAttribute('aria-controls')}`) as HTMLElement).hidden, true);
  asked = [];
  await loaded.app.dispose();
});

test('tombstones, hostile values and a failing why are shown safely', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const entries = [
    { id: 'a', evicted: true, at: '2026-01-02T03:04:05Z', app: null, kind: 'action', outcome: 'ok', omitted: 3 },
    { id: 'b', at: '2026-01-02T03:04:06.123Z', app: null, kind: 'operation', cause: 'a', principal: { id: 'x', kind: 'agent', name: evil, onBehalfOf: { id: 'p', kind: 'person', name: 'Pat' } }, data: { capability: evil, operation: 'send', input: REDACTED, list: [REDACTED, 'y'] }, outcome: 'error', error: { code: 'grant.denied', message: evil } },
  ] as unknown as AuditEntry[];
  const view = auditView(entries, { document, why: () => {
    throw new Error('gone');
  } });
  assert.equal(view.querySelectorAll('img, script').length, 0);
  assert.match(view.textContent ?? '', /no longer kept/);
  assert.match(view.textContent ?? '', /an agent acting for Pat/);
  assert.match(view.textContent ?? '', /2 Jan 2026, 03:04:06 UTC/);
  assert.equal(view.querySelectorAll('.oad-redacted').length, 2);
  (view.querySelector('button[aria-expanded]') as HTMLButtonElement).click();
  assert.match(view.textContent ?? '', /chain of causes is not available/);
  const limited = auditView(entries, { document, limit: 1 });
  assert.equal(limited.querySelectorAll('ul.oad-entries > li').length, 1);
  assert.match(limited.textContent ?? '', /the first 1 shown/);
});
