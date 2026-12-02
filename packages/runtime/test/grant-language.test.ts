/**
 * A kept grant whose reason is one of the app's texts holds while the text
 * the approver read is unchanged: the language whose text was shown is kept
 * with the grant. Adding a language, or editing another language's text,
 * does not ask again; editing the text they read does. A reason written as
 * plain text behaves as it always did.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog, GrantStore } from '@openappdefinition/grants';
import { ManualClock, MemoryStorage } from '../src/index.ts';
import type { ApprovalRequest } from '../src/index.ts';
import { FakeProvider, alice, approver, def, makeHost } from './helpers.ts';

function world() {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const storage = new MemoryStorage();
  let n = 0;
  const audit = new AuditLog({ now: () => clock.now(), newId: () => `r${++n}` });
  const grants = new GrantStore({ now: () => clock.now(), newId: () => `g${++n}`, audit });
  return { clock, storage, audit, grants };
}

type World = ReturnType<typeof world>;

async function load(w: World, definition: unknown, languages: string[]): Promise<ApprovalRequest[]> {
  const seen: ApprovalRequest[][] = [];
  const { host } = makeHost({
    clock: w.clock,
    storage: w.storage,
    audit: w.audit,
    grants: w.grants,
    approver: approver({}, seen),
    providers: [new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] })],
  });
  const r = await host.load(definition, { principal: alice, instance: 'home', env: { languages } });
  if (!r.ok) throw new Error(`load failed: ${r.error.message}`);
  await r.app.settled();
  return seen.flat();
}

function app(strings: Record<string, Record<string, string>>, reason = "=t('why')") {
  return def({
    localization: { default: 'en', strings },
    capabilities: { bank: { contract: 't:bank', description: 'Bank.', config: { accountKind: 'checking' } } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason } },
    actions: { list: { description: 'L.', steps: [{ call: 'bank.listTransactions' }] } },
  });
}

const EN = { why: 'Reads your transactions to chart your spending.', other: 'Something else.' };
const AR = { why: 'يقرأ معاملاتك ليرسم إنفاقك.' };

function valid(w: World) {
  return w.grants.list({ kind: 'capability', app: { instance: 'home' }, valid: true });
}

test('a person who read the Arabic reason keeps their grant while the Arabic text is unchanged', async () => {
  const w = world();
  const first = await load(w, app({ en: EN, ar: AR }), ['ar-EG']);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.reason, AR.why);
  assert.equal(first[0]!.language, 'ar');
  const g = valid(w)[0]!;

  // A language is added: nobody is asked again.
  assert.equal((await load(w, app({ en: EN, ar: AR, ja: { why: 'あなたの取引を読みます。' } }), ['ar-EG'])).length, 0);
  assert.deepEqual(valid(w).map((x) => x.id), [g.id]);

  // Another language's text is edited: nobody is asked again.
  assert.equal((await load(w, app({ en: { ...EN, why: 'Reads your transactions.' }, ar: AR, ja: { why: 'あなたの取引を読みます。' } }), ['ar-EG'])).length, 0);
  assert.deepEqual(valid(w).map((x) => x.id), [g.id]);

  // The text they read is edited: they are asked again, and told that the reason changed.
  const again = await load(w, app({ en: { ...EN, why: 'Reads your transactions.' }, ar: { why: 'يقرأ معاملاتك.' } }), ['ar-EG']);
  assert.equal(again.length, 1);
  assert.equal(again[0]!.replaces, true);
  assert.deepEqual(again[0]!.changes, ['reason']);
  assert.equal(again[0]!.reason, 'يقرأ معاملاتك.');
  assert.equal(w.grants.validity(g.id).valid, false, 'the grant given for the text they read no longer holds');
});

test('a person who read the reason in English, because the Arabic table lacked it, is asked again once an Arabic text is added', async () => {
  const w = world();
  const first = await load(w, app({ en: EN, ar: {} }), ['ar-EG']);
  assert.equal(first[0]!.reason, EN.why);
  assert.equal(first[0]!.language, 'en');
  const g = valid(w)[0]!;
  // Adding an Arabic text changes what a reader of Arabic reads: asked again.
  const again = await load(w, app({ en: EN, ar: AR }), ['ar-EG']);
  assert.equal(again.length, 1);
  assert.equal(again[0]!.reason, AR.why);
  assert.equal(w.grants.validity(g.id).valid, false);
});

test('a reason written as plain text behaves as it always did: other texts change, nobody is asked; it changes, they are', async () => {
  const w = world();
  assert.equal((await load(w, app({ en: EN, ar: AR }, 'Reads your bank.'), ['ar-EG'])).length, 1);
  const g = valid(w)[0]!;
  assert.equal((await load(w, app({ en: { ...EN, why: 'x' }, ar: { why: 'y' } }, 'Reads your bank.'), ['ar-EG'])).length, 0);
  assert.deepEqual(valid(w).map((x) => x.id), [g.id]);
  const again = await load(w, app({ en: EN, ar: AR }, 'Reads your bank account.'), ['ar-EG']);
  assert.equal(again.length, 1);
  assert.deepEqual(again[0]!.changes, ['reason']);
});
