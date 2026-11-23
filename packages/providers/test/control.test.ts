import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { ManualClock } from '@openappdefinition/runtime';
import { OFFLINE_MESSAGE, UNBOUND_MESSAGE, controlProviders, providersFor, reachesNetwork, scriptedInteractions } from '../src/index.ts';
import { alice, appA, counter, ctx, exampleRegistry, readJson, refuses, repo } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

const child = {
  oad: '0.2',
  id: 'com.example.child',
  version: '1.0.0',
  meta: { name: 'Child', description: 'A part.' },
  uses: { catalogs: { core: CORE } },
  capabilities: { clip: { contract: 'core:clipboard', description: 'Copy things.' } },
};

const parent = {
  oad: '0.2',
  id: 'com.example.parent',
  version: '1.0.0',
  meta: { name: 'Parent', description: 'Uses a part.' },
  uses: { catalogs: { core: CORE }, definitions: { childApp: { id: 'com.example.child', version: '^1.0.0' } } },
  capabilities: {
    notify: { contract: 'core:notify', description: 'Tell you things.' },
    tickets: { contract: 'core:records', description: 'Tickets.', config: { collection: 'tickets' } },
    files: { contract: 'core:files', description: 'Your files.', required: false },
  },
  parts: { kid: { definition: 'childApp' } },
};

function linkedOf(definition: unknown, extra: unknown[] = []): Linked {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  for (const d of extra) reg.tryAdd(d);
  const r = check(definition, reg);
  assert.ok(r.linked !== undefined, JSON.stringify(r.diagnostics.filter((d) => d.severity === 'error')));
  return r.linked;
}

function setup(options: { without?: string[]; sample?: unknown } = {}): { control: ReturnType<typeof controlProviders>; online: { value: boolean } } {
  const linked = linkedOf(parent, [child]);
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter(), sample: options.sample ?? {}, interactions: scriptedInteractions() });
  const online = { value: true };
  const control = controlProviders(linked, set.providers, { online: () => online.value, ...(options.without === undefined ? {} : { without: options.without }) });
  return { control, online };
}

function providerOf(control: ReturnType<typeof controlProviders>, contract: string) {
  const p = control.providers.find((x) => x.contract === `org.openappdefinition.core:${contract}`);
  assert.ok(p !== undefined, contract);
  return p;
}

test('which contracts reach a network: services and notifying others, not the device', () => {
  assert.equal(reachesNetwork('org.openappdefinition.core:http', 'get'), true);
  assert.equal(reachesNetwork('org.openappdefinition.core:records', 'list'), true);
  assert.equal(reachesNetwork('org.openappdefinition.core:directory', 'me'), true);
  assert.equal(reachesNetwork('org.openappdefinition.core:notify', 'sendTo'), true);
  assert.equal(reachesNetwork('org.openappdefinition.core:notify', 'send'), false);
  for (const c of ['files', 'media', 'location', 'clipboard', 'share', 'scheduler']) assert.equal(reachesNetwork(`org.openappdefinition.core:${c}`, 'any'), false, c);
  assert.equal(reachesNetwork('com.example.finance:accounts', 'listTransactions'), true, 'a contract outside the core catalog is an outside service');
});

test('offline: services fail as unreachable and their events stop; the device keeps working; back online all is well', async () => {
  const { control, online } = setup({ sample: { tickets: { list: { items: [] } } } });
  const tickets = await providerOf(control, 'records').connect({ collection: 'tickets' }, { app: appA, alias: 'tickets', part: [] });
  const files = await providerOf(control, 'files').connect({}, { app: appA, alias: 'files', part: [] });
  const notify = await providerOf(control, 'notify').connect({}, { app: appA, alias: 'notify', part: [] });
  const heard: unknown[] = [];
  tickets.subscribe!('changed', (p) => heard.push(p));
  online.value = false;
  await refuses(tickets.call('list', {}, ctx()), new RegExp(OFFLINE_MESSAGE));
  await refuses(notify.call('sendTo', { to: 'bob', title: 'Hi' }, ctx()), new RegExp(OFFLINE_MESSAGE));
  assert.equal(typeof (await notify.call('send', { title: 'Hi' }, ctx())), 'string', 'a notification on this device needs no network');
  assert.deepEqual(await files.call('pick', {}, ctx()), [], 'picking files on the device still works (the person cancelled)');
  assert.equal(control.deliver('tickets', 'changed', { id: 'T-1', change: 'deleted' }), 0, 'a service that cannot be reached sends nothing');
  assert.deepEqual(heard, []);
  online.value = true;
  assert.deepEqual(await tickets.call('list', {}, ctx()), { items: [] });
  // An event's person, as a provider says it, is passed on.
  const clipboard = await providerOf(control, 'clipboard').connect({}, { app: appA, alias: 'clip', part: ['kid'] });
  assert.equal(typeof clipboard.call, 'function');
  assert.equal(control.deliver('tickets', 'changed', { id: 'T-1', change: 'deleted' }), 1);
  assert.deepEqual(heard, [{ id: 'T-1', change: 'deleted' }]);
});

test('delivering an event reaches the subscriptions of the alias, and only of a known event', async () => {
  const { control } = setup();
  const tickets = await providerOf(control, 'records').connect({ collection: 'tickets' }, { app: appA, alias: 'tickets', part: [] });
  const heard: unknown[] = [];
  const off = tickets.subscribe!('changed', (p) => heard.push(p));
  const payload = { id: 'T-1', change: 'deleted' };
  assert.equal(control.deliver('tickets', 'changed', payload), 1);
  heard.length = 0;
  assert.throws(() => control.deliver('tickets', 'exploded', {}), /no event "exploded"/);
  assert.throws(() => control.deliver('nobody', 'changed', {}), /no event/);
  assert.throws(() => control.deliver('tickets', 'changed', { when: new Date() }), /JSON data/);
  // The person an event concerns is passed on as a provider would say it.
  const abouts: unknown[] = [];
  const offAbout = tickets.subscribe!('changed', (_p, about) => abouts.push(about));
  control.deliver('tickets', 'changed', payload, { person: { id: 'bob', name: 'Bob' } });
  control.deliver('tickets', 'changed', payload);
  assert.deepEqual(abouts, [{ person: { id: 'bob', name: 'Bob' } }, undefined]);
  offAbout();
  heard.length = 0;
  assert.throws(() => control.deliver('tickets', 'changed', payload, { person: { name: 'no id' } } as never), /about must be/);
  assert.throws(() => control.deliver('tickets', 'changed', payload, { someone: 'x' } as never), /about must be/);
  off();
  assert.equal(control.deliver('tickets', 'changed', payload), 0);
  tickets.subscribe!('changed', (p) => heard.push(p));
  tickets.dispose?.();
  assert.equal(control.deliver('tickets', 'changed', payload), 0, 'a disposed connection hears nothing');
  assert.deepEqual(heard, []);
});

test('an answer replaced from then on: a value, a failure, and the provider\'s own again', async () => {
  const { control, online } = setup({ sample: { tickets: { list: { items: [{ id: 'sample' }] } } } });
  const tickets = await providerOf(control, 'records').connect({ collection: 'tickets' }, { app: appA, alias: 'tickets', part: [] });
  control.answer('tickets', 'list', { value: { items: [{ id: 'replaced' }] } });
  const first = (await tickets.call('list', {}, ctx())) as { items: { id: string }[] };
  first.items[0]!.id = 'changed by the app';
  assert.deepEqual(await tickets.call('list', {}, ctx()), { items: [{ id: 'replaced' }] }, 'every call gets its own copy');
  control.answer('tickets', 'list', { error: 'the help desk is down' });
  await refuses(tickets.call('list', {}, ctx()), /the help desk is down/);
  online.value = false;
  await refuses(tickets.call('list', {}, ctx()), new RegExp(OFFLINE_MESSAGE));
  online.value = true;
  control.answer('tickets', 'list', undefined);
  assert.deepEqual(await tickets.call('list', {}, ctx()), { items: [{ id: 'sample' }] });
  assert.throws(() => control.answer('tickets', 'explode', { value: 1 }), /no operation "explode"/);
  assert.throws(() => control.answer('nobody', 'list', { value: 1 }), /no operation/);
  assert.throws(() => control.answer('tickets', 'list', { value: 1, error: 'x' } as never), /value \} or \{ error/);
  assert.throws(() => control.answer('tickets', 'list', { error: '' }), /message/);
  await refuses(tickets.call('list', {}, ctx(alice, AbortSignal.abort())), /cancelled/);
  // Only the person completes an interactive operation: it can be made to fail, never answered.
  assert.throws(() => control.answer('files', 'pick', { value: [] }), /only the person completes it/);
  control.answer('files', 'pick', { error: 'the picker is broken' });
  const files = await providerOf(control, 'files').connect({}, { app: appA, alias: 'files', part: [] });
  await refuses(files.call('pick', {}, ctx()), /the picker is broken/);
});

test('a capability left unbound does not connect, by alias or by dotted part key; an unknown name is refused', async () => {
  assert.throws(() => setup({ without: ['camera'] }), /declares no capability "camera"/);
  const { control } = setup({ without: ['files', 'kid.clip'] });
  assert.deepEqual(control.without, ['files', 'kid.clip']);
  await refuses(Promise.resolve().then(() => providerOf(control, 'files').connect({}, { app: appA, alias: 'files', part: [] })), new RegExp(UNBOUND_MESSAGE));
  await refuses(Promise.resolve().then(() => providerOf(control, 'clipboard').connect({}, { app: appA, alias: 'clip', part: ['kid'] })), new RegExp(UNBOUND_MESSAGE));
  const tickets = await providerOf(control, 'records').connect({ collection: 'tickets' }, { app: appA, alias: 'tickets', part: [] });
  assert.equal(typeof tickets.call, 'function');
});

test('the examples: a capability outside the core catalog counts as a service', () => {
  const reg = exampleRegistry();
  const linked = check(readJson(join(repo, 'examples/trip-savings/trip-savings.oad.json')), reg).linked!;
  const set = providersFor(linked, { sample: readJson(join(repo, 'examples/trip-savings/sample-data.json')) });
  const control = controlProviders(linked, set.providers);
  const bank = control.providers.find((p) => !p.contract.startsWith('org.openappdefinition.core:'));
  assert.ok(bank !== undefined);
  assert.equal(reachesNetwork(bank.contract, 'listTransactions'), true);
});
