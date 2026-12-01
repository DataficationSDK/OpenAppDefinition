import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Catalog, Linked } from '@openappdefinition/core';
import { ManualClock } from '@openappdefinition/runtime';
import { FileStore, ProviderError, filesProvider, providersFor, scriptedInteractions, scriptedProviders, treeBindings, validateSample } from '../src/index.ts';
import { mentionsFileRef, placeholderSvg, replaceFileRefs } from '../src/filerefs.ts';
import type { FileRef } from '../src/index.ts';
import { EXAMPLES, aborted, agentFor, alice, appA, appB, bob, carol, counter, ctx, exampleRegistry, readJson, refuses, repo, ticks } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

const child = {
  oad: '0.2',
  id: 'com.example.child',
  version: '1.0.0',
  meta: { name: 'Child', description: 'A part.' },
  uses: { catalogs: { core: CORE } },
  capabilities: {
    notify: { contract: 'core:notify', description: 'Tell you things.' },
    clip: { contract: 'core:clipboard', description: 'Copy things.' },
  },
};

const parent = {
  oad: '0.2',
  id: 'com.example.parent',
  version: '1.0.0',
  meta: { name: 'Parent', description: 'Uses a part.' },
  uses: { catalogs: { core: CORE }, definitions: { childApp: { id: 'com.example.child', version: '^1.0.0' } } },
  capabilities: {
    notify: { contract: 'core:notify', description: 'Tell you things.' },
    alerts: { contract: 'core:notify', description: 'Tell others things.' },
    tickets: { contract: 'core:records', description: 'Tickets.', config: { collection: 'tickets' } },
    files: { contract: 'core:files', description: 'Your files.' },
  },
  parts: { kid: { definition: 'childApp', capabilities: { notify: 'notify' } } },
};

/** A connect context with a part path, as hosts that pass one give it. */
function at(alias: string, part: unknown): { app: typeof appA; alias: string } {
  const c = { app: appA, alias, part };
  return c;
}

function linkedOf(definition: unknown, extra: unknown[] = []): Linked {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  for (const d of extra) reg.tryAdd(d);
  const r = check(definition, reg);
  assert.ok(r.linked !== undefined, JSON.stringify(r.diagnostics.filter((d) => d.severity === 'error')));
  return r.linked;
}

test('treeBindings: mapped part capabilities share the parent\'s, unmapped ones are their own', () => {
  const linked = linkedOf(parent, [child]);
  assert.deepEqual(
    treeBindings(linked).map((b) => `${[...b.path, b.alias].join('.')} ${b.contractId}`),
    ['notify org.openappdefinition.core:notify', 'alerts org.openappdefinition.core:notify', 'tickets org.openappdefinition.core:records', 'files org.openappdefinition.core:files', 'kid.clip org.openappdefinition.core:clipboard'],
  );
});

test('scripted: answers with copies of the sample, records calls, and fails clearly without one', async () => {
  const linked = linkedOf(parent, [child]);
  const sample = { notify: { send: 'ntf-1' }, tickets: { list: { items: [{ id: 'T-1', tags: ['a'] }] } } };
  const s = scriptedProviders(linked, sample, { maxCalls: 3 });
  assert.deepEqual(s.providers.map((p) => p.contract), ['org.openappdefinition.core:notify', 'org.openappdefinition.core:records', 'org.openappdefinition.core:files', 'org.openappdefinition.core:clipboard']);
  const records = s.providerFor('org.openappdefinition.core:records')!;
  const i = await records.connect({ collection: 'tickets' }, { app: appA, alias: 'tickets' });
  const page = (await i.call('list', { limit: 5 }, ctx())) as { items: { tags: string[] }[] };
  page.items[0]!.tags.push('changed');
  sample.tickets.list.items[0]!.tags.push('changed too');
  assert.deepEqual(await i.call('list', {}, ctx()), { items: [{ id: 'T-1', tags: ['a'] }] });
  await refuses(i.call('get', { id: 'T-1' }, ctx()), /no sample output for tickets\.get/);
  await refuses(i.call('drop', {}, ctx()), /has no operation/);
  await refuses(i.call('list', {}, ctx(alice, aborted())), /cancelled/);
  // A call refused before it starts (already cancelled) is not recorded; the record keeps the last three.
  assert.deepEqual(s.calls().map((c) => `${c.alias}.${c.operation} ${c.ok}`), ['tickets.list true', 'tickets.get false', 'tickets.drop false']);
  assert.deepEqual(s.calls({ operation: 'get' }).map((c) => c.input), [{ id: 'T-1' }]);
  i.dispose?.();
  await refuses(i.call('list', {}, ctx()), /disconnected/);
  assert.equal(s.covers('tickets'), true);
  assert.equal(s.covers('files'), false);
});

test('scripted: handlers take precedence and events reach connections of the alias', async () => {
  const linked = linkedOf(parent, [child]);
  const s = scriptedProviders(linked, { tickets: { get: { id: 'from-sample' } } }, { handlers: { 'tickets.get': (input) => ({ id: `handled ${String(input['id'])}` }) } });
  const records = s.providerFor('org.openappdefinition.core:records')!;
  const i = await records.connect({ collection: 'tickets' }, { app: appA, alias: 'tickets' });
  assert.deepEqual(await i.call('get', { id: 'x' }, ctx()), { id: 'handled x' });
  s.handle('tickets', 'get', undefined);
  assert.deepEqual(await i.call('get', { id: 'x' }, ctx()), { id: 'from-sample' });
  s.handle('tickets', 'get', async (_input, c) => new Promise((resolve) => c.signal?.addEventListener('abort', () => resolve(null))));
  const ctl = new AbortController();
  const pending = i.call('get', { id: 'x' }, ctx(alice, ctl.signal));
  ctl.abort();
  await refuses(pending, /cancelled/);
  const heard: unknown[] = [];
  i.subscribe!('changed', (p) => heard.push(p));
  assert.equal(s.emit('tickets', 'changed', { id: 'T-1', change: 'deleted' }), 1);
  assert.deepEqual(heard, [{ id: 'T-1', change: 'deleted' }]);
  assert.throws(() => s.emit('tickets', 'exploded', {}), /no event exploded/);
  assert.throws(() => s.emit('nobody', 'changed', {}), /no event/);
  i.dispose?.();
  assert.equal(s.emit('tickets', 'changed', { id: 'T-1', change: 'deleted' }), 0);
});

test('validateSample: unknown aliases, unknown operations and outputs that do not conform', () => {
  const linked = linkedOf(parent, [child]);
  const problems = validateSample(linked, {
    notify: { send: 42, sendTo: 'ntf-2', shout: 'x' },
    tickets: { list: { items: [{ name: 'no id' }] }, get: null, delete: 'yes' },
    'kid.clip': { read: 5 },
    'kid.notify': { send: 'x' },
    clip: { read: 'copied' },
    nobody: { op: 1 },
    files: 'not an object',
  });
  assert.deepEqual(
    problems.map((p) => p.path),
    ['notify.send', 'notify.shout', 'tickets.list', 'tickets.delete', 'kid.clip.read', 'kid.notify', 'nobody', 'files'],
  );
  assert.match(problems[0]!.message, /does not match string/);
  assert.match(problems[2]!.message, /RecordPage/);
  // A dotted key checks the part's own capability; a mapped one is not connected, so it cannot be addressed.
  assert.match(problems[4]!.message, /string\? \(in part kid\)/);
  assert.match(problems[5]!.message, /does not map/);
  assert.deepEqual(validateSample(linked, []), [{ path: '', message: 'the sample document must be an object' }]);
});

test('providersFor: scripted where the sample covers an alias, reference elsewhere, nothing for unknown contracts', async () => {
  const linked = linkedOf(parent, [child]);
  const person = scriptedInteractions({ answers: { pickFiles: { done: true, files: [{ name: 'a.txt', mediaType: 'text/plain', bytes: 'hello' }] } } });
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter('x'), sample: { notify: { send: 'scripted-ntf' } }, interactions: person });
  assert.deepEqual(set.providers.map((p) => p.id), [
    'org.openappdefinition.providers.sample.notify',
    'org.openappdefinition.providers.records',
    'org.openappdefinition.providers.files',
    'org.openappdefinition.providers.clipboard',
  ]);
  const notify = set.providers[0]!;
  const covered = await notify.connect({}, { app: appA, alias: 'notify' });
  const uncovered = await notify.connect({}, { app: appA, alias: 'alerts' });
  assert.equal(await covered.call('send', { title: 'x' }, ctx()), 'scripted-ntf');
  assert.equal(await uncovered.call('send', { title: 'x' }, ctx()), 'x-1');
  assert.equal(set.reference.notify?.outbox().length, 1);
  assert.equal(set.scripted.calls().length, 1);
  // Files reach the shared store, and the set's isHostReference knows their uris.
  const files = await set.providers[2]!.connect({}, { app: appA, alias: 'files' });
  const [ref] = (await files.call('pick', {}, ctx())) as FileRef[];
  assert.equal(set.isHostReference(ref!.uri!, { app: appA }), true);
  assert.equal(set.isHostReference(ref!.uri!, { app: appB }), false, 'a reference is good only for the instance it was issued to');
  // The person is asked in the name of the app.
  assert.deepEqual(person.asked()[0]!.app, { ...appA, name: 'Parent' });
  // A contract this package does not implement and the sample does not cover gets no provider.
  const savings = check(readJson(join(repo, 'examples/trip-savings/trip-savings.oad.json')), exampleRegistry()).linked!;
  assert.deepEqual(providersFor(savings, {}).providers.map((p) => p.contract), ['org.openappdefinition.core:notify']);
  const scriptedBank = providersFor(savings, { sample: { bank: { listTransactions: [] } } }).providers.map((p) => p.contract);
  assert.deepEqual(scriptedBank, ['com.example.finance:accounts', 'org.openappdefinition.core:notify']);
  await ticks(1);
});

test('validateSample: the sample of every example has no problems', (t) => {
  const reg = exampleRegistry();
  let total = 0;
  const names = readdirSync(join(repo, 'examples')).filter((n) => existsSync(join(repo, `examples/${n}/${n}.oad.json`)));
  assert.equal(names.length, 16);
  for (const name of names) {
    const r = check(readJson(join(repo, `examples/${name}/${name}.oad.json`)), reg);
    assert.ok(r.linked !== undefined, `${name} does not link`);
    const problems = validateSample(r.linked, readJson(join(repo, `examples/${name}/sample-data.json`)));
    total += problems.length;
    t.diagnostic(`${name}: ${problems.length === 0 ? 'no problems' : problems.map((p) => `${p.path}: ${p.message}`).join('; ')}`);
  }
  assert.equal(total, 0);
});

test('scripted: an unmapped part capability answers from its dotted key when the host gives the part path', async () => {
  const linked = linkedOf(parent, [child]);
  const s = scriptedProviders(linked, { 'kid.clip': { read: 'from the part' }, clip: { read: 'from the alias' } }, { handlers: { 'kid.clip.write': () => true } });
  const clip = s.providerFor('org.openappdefinition.core:clipboard')!;
  const inPart = await clip.connect({}, at('clip', ['kid']));
  const noPart = await clip.connect({}, { app: appA, alias: 'clip' });
  const otherPart = await clip.connect({}, at('clip', ['other']));
  const malformed = await clip.connect({}, at('clip', 'kid'));
  assert.equal(await inPart.call('read', {}, ctx()), 'from the part');
  assert.equal(await inPart.call('write', { text: 'x' }, ctx()), true);
  assert.equal(await noPart.call('read', {}, ctx()), 'from the alias');
  assert.equal(await otherPart.call('read', {}, ctx()), 'from the alias');
  assert.equal(await malformed.call('read', {}, ctx()), 'from the alias');
  await refuses(noPart.call('write', { text: 'x' }, ctx()), /no sample output for clip\.write/);
  assert.deepEqual(s.calls({ alias: 'kid.clip' }).map((c) => `${c.part.join('.')} ${c.operation} ${c.ok}`), ['kid read true', 'kid write true']);
  assert.equal(s.covers('clip', ['kid']), true);
  assert.equal(s.covers('clip'), true);
  // Without an alias key, only the part path reaches the dotted samples.
  const only = scriptedProviders(linked, { 'kid.clip': { read: 'part only' } });
  assert.equal(only.covers('clip', ['kid']), true);
  assert.equal(only.covers('clip'), false);
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter('p'), sample: { 'kid.clip': { read: 'part only' } } });
  const router = set.providers.find((p) => p.contract === 'org.openappdefinition.core:clipboard')!;
  assert.equal(await (await router.connect({}, at('clip', ['kid']))).call('read', {}, ctx()), 'part only');
  // A host that gives no part path gets the reference clipboard, which is empty.
  assert.equal(await (await router.connect({}, { app: appA, alias: 'clip' })).call('read', {}, ctx()), null);
});

test('scripted: events can be pushed to one part by its dotted key', async () => {
  const kidRecords = { ...child, capabilities: { ...child.capabilities, tickets: { contract: 'core:records', description: 'Tickets.', config: { collection: 'kid' } } } };
  const linked = linkedOf(parent, [kidRecords]);
  const s = scriptedProviders(linked, {});
  const records = s.providerFor('org.openappdefinition.core:records')!;
  const root = await records.connect({ collection: 'tickets' }, at('tickets', []));
  const kid = await records.connect({ collection: 'kid' }, at('tickets', ['kid']));
  const heard: string[] = [];
  root.subscribe!('changed', () => heard.push('root'));
  kid.subscribe!('changed', () => heard.push('kid'));
  assert.equal(s.emit('kid.tickets', 'changed', { id: 'a', change: 'deleted' }), 1);
  assert.deepEqual(heard, ['kid']);
  assert.equal(s.emit('tickets', 'changed', { id: 'a', change: 'deleted' }), 2);
  assert.throws(() => s.emit('kid.notify', 'changed', {}), /no event/);
});

test('scripted: file references in sample outputs are issued by the shared store to the calling instance', async () => {
  const registry = exampleRegistry();
  const linked = check(readJson(join(repo, 'examples/site-inspection/site-inspection.oad.json')), registry).linked!;
  const sample = readJson(join(repo, 'examples/site-inspection/sample-data.json')) as { camera: { capturePhoto: FileRef } };
  const person = scriptedInteractions({ answers: { capturePhoto: { done: true } } });
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter('f'), sample, interactions: person });
  assert.equal(set.scripted.store, set.files);
  const camera = set.providers.find((p) => p.contract === 'org.openappdefinition.core:media')!;
  const instance = await camera.connect({}, { app: appA, alias: 'camera' });
  const ref = (await instance.call('capturePhoto', { facing: 'back' }, ctx())) as FileRef;
  // The sample answers only once the person has taken the photo in the host's interface.
  assert.deepEqual(person.asked()[0]!.interaction, { kind: 'capturePhoto', facing: 'back' });
  assert.deepEqual(set.files.handings(ref.id), [{ app: appA, person: 'alice', via: 'sample' }]);
  assert.notEqual(ref.uri, sample.camera.capturePhoto.uri);
  assert.equal(set.isHostReference(ref.uri!, { app: appA }), true);
  assert.equal(set.isHostReference(sample.camera.capturePhoto.uri!, { app: appA }), false);
  assert.equal(ref.name, 'IMG_2048.jpg');
  assert.equal(ref.mediaType, 'image/svg+xml');
  const shown = set.files.resolve(ref.uri!, appA)!;
  assert.equal(shown.mediaType, 'image/svg+xml');
  assert.match(new TextDecoder().decode(shown.bytes), /^<svg [^>]*>.*>IMG_2048\.jpg<\/text><\/svg>$/);
  assert.equal(set.files.resolve(ref.uri!, appB), undefined);
  // The calling instance can read it through the files provider; another instance cannot.
  const { filesProvider } = await import('../src/index.ts');
  const files = filesProvider({ store: set.files });
  assert.match(String(await (await files.connect({}, { app: appA, alias: 'files' })).call('read', { file: ref }, ctx())), /<svg/);
  await refuses((await files.connect({}, { app: appB, alias: 'files' })).call('read', { file: ref }, ctx()), /not available/);
  // The sample itself is unchanged, and each call issues a fresh file.
  const again = (await instance.call('capturePhoto', {}, ctx())) as FileRef;
  assert.notEqual(again.id, ref.id);
  assert.equal(sample.camera.capturePhoto.uri, 'host-file://photos/IMG_2048.jpg');
});

test('scripted: file content comes from the files option, and untrusted names are escaped', async () => {
  const linked = linkedOf(parent, [child]);
  const store = new FileStore({ insecureIdsForTests: counter('s') });
  const person = scriptedInteractions({ answers: { pickFiles: { done: true }, saveFile: { done: true } } });
  const s = scriptedProviders(
    linked,
    {
      files: {
        pick: [
          { id: 'a', name: 'notes.txt', mediaType: 'text/plain', uri: 'sample:notes' },
          { id: 'b', name: '<script>alert("x")<script>&\'.png', mediaType: 'image/png' },
          { id: 'c', name: '../../etc/passwd', mediaType: 'application/pdf' },
        ],
        save: null,
      },
    },
    { store, files: { 'sample:notes': { bytes: 'hello', mediaType: 'text/plain' } }, interactions: person },
  );
  const files = s.providerFor('org.openappdefinition.core:files')!;
  const i = await files.connect({}, { app: appA, alias: 'files' });
  const [notes, image, pdf] = (await i.call('pick', {}, ctx())) as FileRef[];
  assert.deepEqual([...store.resolve(notes!.uri!, appA)!.bytes], [...new TextEncoder().encode('hello')]);
  const svg = new TextDecoder().decode(store.resolve(image!.uri!, appA)!.bytes);
  assert.ok(!svg.includes('<script>'));
  assert.match(svg, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;script&gt;&amp;&apos;\.png/);
  const direct = placeholderSvg(`</text><script>x</script>\u0001\ud800${'n'.repeat(100)}`);
  assert.ok(!direct.includes('<script>') && !direct.includes('\u0001') && !direct.includes('\ud800'));
  assert.equal(direct.split('</text>').length, 2);
  assert.ok(direct.includes('&lt;/text&gt;&lt;script&gt;'));
  assert.match(direct, /\.\.\.<\/text><\/svg>$/);
  assert.equal(pdf!.name, 'file');
  assert.equal(pdf!.mediaType, 'application/pdf');
  assert.equal(pdf!.size, 0);
  assert.equal(await i.call('save', { name: 'x', content: 'y' }, ctx()), null);
  // The person's save interface is handed the content the app asked to save.
  assert.deepEqual(person.asked({ kind: 'saveFile' }).map((x) => x.interaction), [{ kind: 'saveFile', name: 'x', mediaType: 'application/octet-stream', size: 1, bytes: new TextEncoder().encode('y') }]);
});

test('scripted: a save counts its bytes once against the record budget, which still drops what exceeds it', async () => {
  const MiB = 1024 * 1024;
  // Room for one save of 1 MiB and its few hundred bytes of description, and no more.
  const person = scriptedInteractions({ answers: { saveFile: { done: true } }, maxAskedBytes: MiB + 4096 });
  const i = await filesProvider({ store: new FileStore({ insecureIdsForTests: counter('r'), clock: new ManualClock() }), interactions: person }).connect({}, { app: appA, alias: 'files', part: [] });
  const saved = (): { name: string; bytes: number }[] =>
    person.asked({ kind: 'saveFile' }).map((x) => (x.interaction.kind === 'saveFile' ? { name: x.interaction.name, bytes: x.interaction.bytes.byteLength } : { name: '', bytes: -1 }));
  assert.notEqual(await i.call('save', { name: 'first.bin', content: 'a'.repeat(MiB) }, ctx()), null);
  assert.deepEqual(saved(), [{ name: 'first.bin', bytes: MiB }]);
  const [first] = person.asked({ kind: 'saveFile' });
  assert.ok(first?.interaction.kind === 'saveFile' && first.interaction.bytes.every((b) => b === 0x61));
  // A save larger than the whole budget is not recorded, and leaves the record as it was.
  assert.notEqual(await i.call('save', { name: 'huge.bin', content: 'b'.repeat(MiB + 4096) }, ctx()), null);
  assert.deepEqual(saved(), [{ name: 'first.bin', bytes: MiB }]);
  // A second save of 1 MiB fits only by dropping the first.
  assert.notEqual(await i.call('save', { name: 'second.bin', content: 'c'.repeat(MiB) }, ctx()), null);
  assert.deepEqual(saved(), [{ name: 'second.bin', bytes: MiB }]);
});

test('file references are found by declared type, also inside declared types', () => {
  const core = readJson(join(repo, 'catalogs/core/core.oadcatalog.json')) as Catalog;
  const catalog = {
    ...core,
    types: {
      ...core.types,
      Report: { type: 'object', properties: { title: { type: 'string' }, photo: { $ref: '#/types/FileRef' }, more: { type: 'array', items: { $ref: '#/types/FileRef' } }, maybe: { oneOf: [{ $ref: '#/types/FileRef' }, { type: 'null' }] } } },
    },
  } as Catalog;
  const file = { id: 'x', name: 'a.png', mediaType: 'image/png' };
  assert.equal(mentionsFileRef(catalog, 'Report'), true);
  assert.equal(mentionsFileRef(catalog, 'FileRef?'), true);
  assert.equal(mentionsFileRef(catalog, 'Record'), false);
  assert.equal(mentionsFileRef(catalog, 'string'), false);
  assert.equal(mentionsFileRef({ ...catalog, id: 'com.example.other' } as Catalog, 'FileRef'), false);
  let n = 0;
  const out = replaceFileRefs(catalog, 'Report[]', [{ title: 'FileRef-looking text', photo: file, more: [file, file], maybe: null }], () => `issued-${++n}`);
  assert.deepEqual(out, [{ title: 'FileRef-looking text', photo: 'issued-1', more: ['issued-2', 'issued-3'], maybe: null }]);
});

test('scripted: an interactive operation is put to the person first; with no interaction host it is unavailable', async () => {
  const registry = exampleRegistry();
  const linked = check(readJson(join(repo, 'examples/site-inspection/site-inspection.oad.json')), registry).linked!;
  const sample = readJson(join(repo, 'examples/site-inspection/sample-data.json'));
  // No interaction host: the sample never answers by itself.
  const bare = providersFor(linked, { clock: new ManualClock(), newId: counter('f'), sample });
  const camera = await bare.providers.find((p) => p.contract === 'org.openappdefinition.core:media')!.connect({}, { app: appA, alias: 'camera' });
  const e = await refuses(camera.call('capturePhoto', {}, ctx()), /no interface/);
  assert.equal((e as ProviderError).code, 'capability.unavailable');
  assert.equal(bare.files.list().length, 0);
  // A person who cancels gives the contract's answer for a cancel.
  const person = scriptedInteractions({ answers: { capturePhoto: (req) => (req.person.id === 'bob' ? { done: false } : { done: true }) } });
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter('g'), sample, interactions: person });
  const cam = await set.providers.find((p) => p.contract === 'org.openappdefinition.core:media')!.connect({}, { app: appA, alias: 'camera' });
  assert.equal(await cam.call('capturePhoto', {}, ctx(bob)), null);
  assert.equal(((await cam.call('capturePhoto', {}, ctx(agentFor(carol)))) as FileRef).name, 'IMG_2048.jpg');
  assert.deepEqual(
    person.asked().map((a) => [a.person.id, a.agent?.id ?? null, a.app.name]),
    [
      ['bob', null, 'Site inspection'],
      ['carol', 'agent-1', 'Site inspection'],
    ],
  );
  // Location is not interactive: its sample answers at once.
  const location = await set.providers.find((p) => p.contract === 'org.openappdefinition.core:location')!.connect({}, { app: appA, alias: 'location' });
  assert.equal(typeof ((await location.call('current', {}, ctx())) as { latitude: number }).latitude, 'number');
  assert.equal(person.asked().length, 2);
});

test('scripted: an interactive operation of a contract outside the core catalog is asked as an operation', async () => {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  reg.tryAdd(readJson(join(repo, 'packages/runtime/test/fixtures/catalogs/test.oadcatalog.json')));
  const definition = {
    oad: '0.2',
    id: 'com.example.lookup',
    version: '1.0.0',
    meta: { name: 'Lookup', description: 'Asks a person to pick.' },
    uses: { catalogs: { test: { id: 'org.openappdefinition.test', version: '^1.2.0' } } },
    capabilities: { look: { contract: 'test:lookup', description: 'Look things up.' } },
  };
  const r = check(definition, reg);
  assert.ok(r.linked !== undefined, JSON.stringify(r.diagnostics.filter((d) => d.severity === 'error')));
  const person = scriptedInteractions({ answers: { operation: (req) => ({ done: req.person.id === 'alice' }) } });
  const s = scriptedProviders(r.linked, { look: { pick: 'picked' } }, { interactions: person });
  const look = await s.providers[0]!.connect({}, { app: appA, alias: 'look' });
  assert.equal(await look.call('pick', {}, ctx()), 'picked');
  await refuses(look.call('pick', {}, ctx(bob)), /did not complete/);
  assert.deepEqual(person.asked()[0]!.interaction, { kind: 'operation', contract: 'org.openappdefinition.test:lookup', operation: 'pick', input: {} });
});

test('scripted: answers for one person come first; an answer with no person applies to everyone', async () => {
  const linked = linkedOf(parent, [child]);
  const sample = {
    tickets: { list: { items: [{ id: 'everyone' }] }, get: null },
    $person: {
      bob: { tickets: { list: { items: [{ id: 'bob only' }] } } },
      carol: { 'kid.clip': { read: 'carol in the part' } },
    },
  };
  assert.deepEqual(validateSample(linked, sample), []);
  const s = scriptedProviders(linked, sample);
  const records = s.providerFor('org.openappdefinition.core:records')!;
  const i = await records.connect({ collection: 'tickets' }, { app: appA, alias: 'tickets' });
  assert.deepEqual(await i.call('list', {}, ctx(alice)), { items: [{ id: 'everyone' }] });
  assert.deepEqual(await i.call('list', {}, ctx(bob)), { items: [{ id: 'bob only' }] });
  assert.deepEqual(await i.call('list', {}, ctx(agentFor(bob))), { items: [{ id: 'bob only' }] });
  assert.equal(await i.call('get', { id: 'x' }, ctx(bob)), null, 'what Bob has no answer of his own for comes from the general one');
  assert.deepEqual(s.calls({ person: 'bob' }).map((c) => c.operation), ['list', 'list', 'get']);
  assert.deepEqual(s.calls({ person: 'alice' })[0]!.person, { id: 'alice', name: 'Alice' });
  // A capability only one person has answers for is covered, and answers nobody else.
  assert.equal(s.covers('clip', ['kid']), true);
  const clip = await s.providerFor('org.openappdefinition.core:clipboard')!.connect({}, at('clip', ['kid']));
  assert.equal(await clip.call('read', {}, ctx(carol)), 'carol in the part');
  await refuses(clip.call('read', {}, ctx(alice)), /no sample output for kid\.clip\.read/);
  // Handlers and events see the person too.
  s.handle('tickets', 'count', (_input, c) => ({ count: c.person?.id === 'carol' ? 3 : 0 }));
  assert.deepEqual(await i.call('count', {}, ctx(carol)), { count: 3 });
  const abouts: unknown[] = [];
  i.subscribe!('changed', (_p, about) => abouts.push(about));
  s.emit('tickets', 'changed', { id: 'T-1', change: 'deleted' }, { person: { id: 'bob' } });
  s.emit('tickets', 'changed', { id: 'T-1', change: 'deleted' });
  assert.deepEqual(abouts, [{ person: { id: 'bob' } }, undefined]);
  // Problems in the per-person section are reported where they are.
  assert.deepEqual(
    validateSample(linked, { $person: { bob: { tickets: { list: 5 }, nobody: {} }, '': {} }, $people: {} }).map((p) => p.path),
    ['$people', '$person.bob.tickets.list', '$person.bob.nobody', '$person.'],
  );
  assert.deepEqual(validateSample(linked, { $person: [] }).map((p) => p.path), ['$person']);
});

test('validateSample: each key is found by its name, so the work is the bindings plus the keys, not their product', () => {
  const capabilities: Record<string, unknown> = {};
  for (let i = 0; i < 400; i++) capabilities[`c${i}`] = { contract: 'core:notify', description: 'T' };
  const linked = linkedOf({ ...parent, capabilities: { ...parent.capabilities, ...capabilities } }, [child]);
  const bindings = treeBindings(linked).length;
  const sample: Record<string, unknown> = { 'kid.clip': { read: 'x' }, c7: { send: 'ntf-1' }, notify: { shout: 1 } };
  for (let i = 0; i < 300; i++) sample[`s${i}`] = {};
  const work = { steps: 0 };
  const problems = validateSample(linked, sample, work);
  assert.equal(work.steps, bindings + 303);
  assert.deepEqual(problems.map((p) => p.path), ['notify.shout', ...Array.from({ length: 300 }, (_, i) => `s${i}`)]);
  assert.match(problems[1]!.message, /declares no capability s0 that a provider is connected for/);
});
