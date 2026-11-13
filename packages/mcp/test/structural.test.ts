/**
 * The adapter uses only the members of the app that check the caller
 * (`invoke`, `read`), the change signals (`subscribe`, `onEvent`) and the
 * app's description (`ref`, `linked`, `report`). The app is wrapped in a
 * proxy that records and throws on anything else, and a whole session runs
 * through it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ConfirmationPolicy } from '../src/index.ts';
import type { AgentHost } from '../src/index.ts';
import type { Host } from '@openappdefinition/runtime';
import { SECRET_PIN, agentFor, alice, connect, delegate, guardedApp, loadOk, makeHost, savings, ticks } from './helpers.ts';
import type { ConnectOptions } from './helpers.ts';

/** The host, narrowed the same way: only the grant store's effectiveAccess and list, the audit log's query, get and append, and the clock. */
function guardedHost(host: Host, violations: string[]): AgentHost {
  const only = <T extends object>(target: T, allowed: string[], what: string): T =>
    new Proxy(target, {
      get(t, prop) {
        if (typeof prop !== 'string' || !allowed.includes(prop)) {
          violations.push(`${what}.${String(prop)}`);
          throw new Error(`the adapter used ${what}.${String(prop)}`);
        }
        const v = Reflect.get(t, prop, t) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
  return only(
    {
      grants: only(host.grants, ['effectiveAccess', 'list'], 'grants'),
      audit: only(host.audit, ['query', 'get', 'append'], 'audit'),
      clock: only(host.clock, ['now', 'setTimer', 'clearTimer'], 'clock'),
    },
    ['grants', 'audit', 'clock'],
    'host',
  );
}

for (const [label, confirmation, connectOptions] of [
  ['refuse', 'refuse', {}],
  ['ask', { mode: 'ask', ask: async () => true }, {}],
  ['elicit', 'elicit', { elicit: () => ({ action: 'accept', content: { confirm: true } }) }],
] as [string, ConfirmationPolicy, ConnectOptions][]) {
  test(`a whole session touches only the agent members of the app (${label})`, async () => {
    const { host } = makeHost();
    const realApp = await loadOk(host, savings());
    await realApp.invoke('setPin', { value: SECRET_PIN }, { principal: alice, surface: null });
    const agent = agentFor(alice);
    const grant = delegate(host, realApp, agent, { actions: '*', resources: '*' });
    const violations: string[] = [];
    const app = guardedApp(realApp, violations);
    const s = await connect({ host: guardedHost(host, violations), app, principal: agent, confirmation }, connectOptions);
    const base = `oad://com.example.savings/${realApp.ref.instance}`;

    const { tools } = await s.client.listTools();
    for (const t of tools) await s.call(t.name, { amount: 2, guess: 'x' });
    await s.call('deposit', { amount: 3 });
    await s.call('internalOrUnknown');
    await s.call('deposit', { amount: 'x'.repeat(100_000) });
    const { resources } = await s.client.listResources();
    for (const r of resources) await s.client.readResource({ uri: r.uri });
    await s.client.readResource({ uri: `${base}/state/pin` }).catch(() => {});
    await s.client.subscribeResource({ uri: `${base}/state/saved` });
    await s.client.subscribeResource({ uri: `${base}/events` });
    await realApp.invoke('deposit', { amount: 5 }, { principal: alice, surface: null });
    await realApp.settled();
    await ticks();
    assert.ok(s.updates.length > 0);
    await s.client.unsubscribeResource({ uri: `${base}/state/saved` });
    s.agent.refresh();
    host.grants.revoke(grant.id, alice);
    await realApp.invoke('deposit', { amount: 5 }, { principal: alice, surface: null });
    await realApp.settled();
    await ticks();
    await s.client.listTools();
    await s.client.listResources();
    await s.call('deposit', { amount: 1 });
    await s.close();
    assert.deepEqual(violations, []);
  });
}

test('the guard itself catches a use of a host-internal member', async () => {
  const { host } = makeHost();
  const realApp = await loadOk(host, savings());
  const violations: string[] = [];
  const app = guardedApp(realApp, violations) as unknown as { snapshot(): unknown; parts: unknown };
  assert.throws(() => app.snapshot());
  assert.throws(() => app.parts);
  assert.deepEqual(violations, ['get snapshot', 'get parts']);
});
