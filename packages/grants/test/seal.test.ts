import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, GrantStore, openSnapshot, sealSnapshot } from '../src/index.ts';
import type { SealedSnapshot } from '../src/index.ts';
import { APP, agent, alice, installed } from './helpers.ts';

const KEY = new Uint8Array(32).map((_, i) => i + 1);
const OTHER_KEY = new Uint8Array(32).map((_, i) => 200 - i);

async function rejectsWith(p: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

describe('sealSnapshot and openSnapshot', () => {
  it('round-trips a grant snapshot and an audit snapshot', async () => {
    const h = installed();
    h.store.delegate('g1', agent('bot', alice), { actions: ['x'] }, alice);
    const sealed = await sealSnapshot(h.store.snapshot(), KEY, { sequence: 3 });
    assert.equal(sealed.format, 'oad-sealed');
    assert.equal(sealed.version, 1);
    assert.equal(sealed.sequence, 3);
    assert.equal(sealed.text, JSON.stringify(h.store.snapshot()));
    assert.match(sealed.mac, /^[A-Za-z0-9_-]{43}$/);
    const opened = await openSnapshot(JSON.parse(JSON.stringify(sealed)), KEY, { minSequence: 3 });
    const restored = new GrantStore({ now: h.now, newId: () => 'z' });
    restored.restore(opened);
    assert.deepEqual(restored.snapshot(), h.store.snapshot());

    const audit = await sealSnapshot(h.log.snapshot(), KEY);
    assert.equal(audit.sequence, undefined);
    assert.equal(Object.hasOwn(audit, 'sequence'), false);
    assert.deepEqual(await openSnapshot(audit, KEY), h.log.snapshot());
  });

  it('accepts an HMAC CryptoKey', async () => {
    const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    const sealed = await sealSnapshot({ a: 1 }, key);
    assert.deepEqual(await openSnapshot(sealed, key), { a: 1 });
    const signOnly = await crypto.subtle.importKey('raw', KEY, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    await rejectsWith(openSnapshot(await sealSnapshot({ a: 1 }, signOnly), signOnly), 'invalid');
    const sha1 = await crypto.subtle.importKey('raw', KEY, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign', 'verify']);
    await rejectsWith(sealSnapshot({ a: 1 }, sha1), 'invalid');
  });

  it('detects a self-consistent edit that restore alone cannot', async () => {
    const h = installed();
    const bot = agent('bot', alice);
    const g = h.store.delegate('g1', bot, { actions: ['x'], duration: 'P1D' }, alice);
    const sealed = await sealSnapshot(h.store.snapshot(), KEY);
    // Drop the expiry of the delegated grant: still a structurally valid snapshot.
    const edited = JSON.parse(sealed.text) as { grants: { id: string; expiresAt?: string }[] };
    delete edited.grants.find((x) => x.id === g.id)!.expiresAt;
    new GrantStore({ now: h.now, newId: () => 'z' }).restore(edited);
    await rejectsWith(openSnapshot({ ...sealed, text: JSON.stringify(edited) }, KEY), 'tampered');
  });

  it('refuses any change to the text, the tag, the sequence or the key', async () => {
    const sealed = await sealSnapshot({ grants: [1, 2, 3] }, KEY, { sequence: 7 });
    const variants: unknown[] = [
      { ...sealed, text: sealed.text.replace('3', '4') },
      { ...sealed, text: `${sealed.text} ` },
      { ...sealed, sequence: 8 },
      { ...sealed, sequence: 6 },
      { format: sealed.format, version: sealed.version, text: sealed.text, mac: sealed.mac },
      { ...sealed, mac: sealed.mac.slice(0, -1) + (sealed.mac.endsWith('A') ? 'B' : 'A') },
      { ...sealed, mac: `${sealed.mac}=` },
      { ...sealed, mac: sealed.mac.slice(1) },
      { ...sealed, mac: '' },
      { ...sealed, mac: 42 },
      { ...sealed, text: { grants: [1, 2, 3] } },
      { ...sealed, format: 'oad-grants' },
      { ...sealed, version: 2 },
      { ...sealed, sequence: -1 },
      { ...sealed, sequence: 1.5 },
      { ...sealed, sequence: '7' },
      { ...sealed, extra: true },
      Object.defineProperty({ ...sealed }, 'text', { get: () => sealed.text, enumerable: true }),
      null,
      [],
      'sealed',
      Object.assign(Object.create({ polluted: true }), sealed),
    ];
    for (const v of variants) await rejectsWith(openSnapshot(v, KEY), 'tampered');
    await rejectsWith(openSnapshot(sealed, OTHER_KEY), 'tampered');
    assert.deepEqual(await openSnapshot(sealed, KEY), { grants: [1, 2, 3] });
  });

  it('refuses a replayed older snapshot when the host gives the last sequence it wrote', async () => {
    const h = installed();
    const bot = agent('bot', alice);
    const g = h.store.delegate('g1', bot, { actions: ['x'] }, alice);
    const before = await sealSnapshot(h.store.snapshot(), KEY, { sequence: 1 });
    h.store.revoke(g.id, alice);
    const after = await sealSnapshot(h.store.snapshot(), KEY, { sequence: 2 });
    await rejectsWith(openSnapshot(before, KEY, { minSequence: 2 }), 'tampered');
    const opened = await openSnapshot(after, KEY, { minSequence: 2 });
    const store = new GrantStore({ now: h.now, newId: () => 'z' });
    store.restore(opened);
    assert.equal(store.authorizeAction({ app: APP, principal: bot, action: 'x' }).allowed, false);
    const unsequenced = await sealSnapshot(h.store.snapshot(), KEY);
    await rejectsWith(openSnapshot(unsequenced, KEY, { minSequence: 0 }), 'tampered');
    // Without minSequence the host has said nothing about order.
    assert.ok(await openSnapshot(before, KEY));
  });

  it('refuses unusable keys, sequences and values when sealing', async () => {
    await rejectsWith(sealSnapshot({}, new Uint8Array(16)), 'invalid');
    await rejectsWith(sealSnapshot({}, 'secret' as never), 'invalid');
    await rejectsWith(sealSnapshot({}, null as never), 'invalid');
    await rejectsWith(sealSnapshot({}, KEY, { sequence: -1 }), 'invalid');
    await rejectsWith(sealSnapshot({}, KEY, { sequence: Number.MAX_SAFE_INTEGER + 1 }), 'invalid');
    await rejectsWith(sealSnapshot(undefined, KEY), 'invalid');
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    await rejectsWith(sealSnapshot(cyclic, KEY), 'invalid');
    await rejectsWith(openSnapshot({}, KEY, { minSequence: -2 }), 'invalid');
    await rejectsWith(openSnapshot({}, new Uint8Array(8)), 'invalid');
  });

  it('binds the sequence and the text so that they cannot be shifted into each other', async () => {
    const a = await sealSnapshot('1\n2', KEY, { sequence: 1 });
    const b: SealedSnapshot = { ...a, sequence: 12, text: JSON.stringify('1\n2').slice(1) };
    await rejectsWith(openSnapshot(b, KEY), 'tampered');
    const c = await sealSnapshot({ x: 1 }, KEY);
    const d = await sealSnapshot({ x: 1 }, KEY, { sequence: 0 });
    assert.notEqual(c.mac, d.mac);
    await rejectsWith(openSnapshot({ ...c, sequence: 0 }, KEY), 'tampered');
  });
});
