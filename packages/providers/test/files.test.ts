import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualClock } from '@openappdefinition/runtime';
import type { AppRef, FileRefPolicy } from '@openappdefinition/runtime';
import { FileStore, ProviderError, clipboardProvider, filesProvider, mediaProvider, placeholderPhoto, placeholderRecording, scriptedInteractions, shareProvider } from '../src/index.ts';
import type { FileContent, FileRef, ScriptedInteractions } from '../src/index.ts';
import { aborted, agentFor, alice, appA, appB, appFor, bob, carol, connect, counter, ctx, refuses } from './helpers.ts';

function store(): FileStore {
  return new FileStore({ insecureIdsForTests: counter('f'), clock: new ManualClock() });
}

const csv: FileContent = { name: 'people.csv', mediaType: 'text/csv', bytes: 'name,age,"note, quoted"\r\nAda,36,"said ""hi"""\nBo,,\n\n' };
const photo: FileContent = { name: 'cat.png', mediaType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) };

function asks(answers: Parameters<typeof scriptedInteractions>[0] = {}): ScriptedInteractions {
  return scriptedInteractions(answers);
}

const picks = (...files: FileContent[]): ScriptedInteractions => asks({ answers: { pickFiles: { done: true, files } } });

test('files: pick is put to the person of the call, filtered by kind and count, and stored as handed by them', async () => {
  const s = store();
  const person = picks(csv, photo);
  const p = filesProvider({ store: s, interactions: person, appName: () => 'Expense tracker' });
  const i = await connect(p, {}, appA, 'files');
  const one = (await i.call('pick', {}, ctx())) as FileRef[];
  assert.equal(one.length, 1);
  assert.deepEqual(one[0], { id: 'f-1', name: 'people.csv', mediaType: 'text/csv', size: 52, uri: 'oad-file:f-2' });
  const images = (await i.call('pick', { accept: ['image'], multiple: true }, ctx(bob))) as FileRef[];
  assert.deepEqual(images.map((f) => f.name), ['cat.png']);
  const asked = person.asked();
  assert.deepEqual(asked[0], {
    interaction: { kind: 'pickFiles', accept: ['any'], multiple: false },
    app: { ...appA, name: 'Expense tracker' },
    alias: 'files',
    part: [],
    person: { id: 'alice', name: 'Alice' },
    agent: null,
    done: true,
  });
  assert.deepEqual(asked[1]!.person, { id: 'bob', name: 'Bob' });
  assert.deepEqual(s.handings(one[0]!.id), [{ app: appA, person: 'alice', via: 'pick' }]);
  assert.deepEqual(s.handings(images[0]!.id), [{ app: appA, person: 'bob', via: 'pick' }]);
  await refuses(i.call('pick', { accept: ['executable'] }, ctx()), /accept/);
  await refuses(i.call('pick', { accept: [] }, ctx()), /accept/);
  await refuses(i.call('pick', { multiple: 'yes' }, ctx()), /true or false/);

  // A person who cancels gives the app nothing.
  const cancelling = await connect(filesProvider({ store: s, interactions: asks() }));
  assert.deepEqual(await cancelling.call('pick', {}, ctx()), []);
  const broken = await connect(
    filesProvider({
      store: s,
      interactions: {
        ask: () => {
          throw new Error('/Users/alice/Documents/private.txt not readable');
        },
      },
    }),
  );
  const e = await refuses(broken.call('pick', {}, ctx()), /could not ask/);
  assert.ok(!e.message.includes('alice/Documents'));
});

test('files: with no interaction interface, pick and save fail as unavailable and never answer by themselves', async () => {
  const s = store();
  const i = await connect(filesProvider({ store: s }));
  const pick = await refuses(i.call('pick', {}, ctx()), /no interface in which a person can complete this/);
  assert.ok(pick instanceof ProviderError);
  assert.equal(pick.code, 'capability.unavailable');
  const save = await refuses(i.call('save', { name: 'a.txt', content: 'x' }, ctx()), /no interface/);
  assert.equal((save as ProviderError).code, 'capability.unavailable');
  assert.equal(s.list().length, 0, 'nothing was stored');
  // Work that acts for no person cannot ask anyone either.
  const withHost = await connect(filesProvider({ store: s, interactions: picks(csv) }));
  const nobody = await refuses(withHost.call('pick', {}, ctx(agentFor(null))), /acts for no person/);
  assert.equal((nobody as ProviderError).code, 'capability.unavailable');
});

test('files: an agent that starts the work is named to the host, and the person it acts for is asked', async () => {
  const person = picks(csv);
  const i = await connect(filesProvider({ store: store(), interactions: person }));
  await i.call('pick', {}, ctx(agentFor(alice)));
  await i.call('pick', {}, ctx(appFor(agentFor(bob, 'agent-2'))));
  assert.deepEqual(
    person.asked().map((a) => [a.person.id, a.agent]),
    [
      ['alice', { id: 'agent-1', name: 'Helper' }],
      ['bob', { id: 'agent-2', name: 'Helper' }],
    ],
  );
});

test('files: read returns text, json, records and base64', async () => {
  const s = store();
  const i = await connect(filesProvider({ store: s, interactions: asks({ answers: { pickFiles: { done: true, files: [csv] }, saveFile: { done: true } } }) }), {}, appA);
  const [ref] = (await i.call('pick', {}, ctx())) as FileRef[];
  assert.equal(await i.call('read', { file: ref }, ctx()), csv.bytes);
  assert.deepEqual(await i.call('read', { file: ref, as: 'records' }, ctx()), [
    { name: 'Ada', age: '36', 'note, quoted': 'said "hi"' },
    { name: 'Bo', age: '', 'note, quoted': '' },
  ]);
  await refuses(i.call('read', { file: ref, as: 'json' }, ctx()), /not valid JSON/);
  const saved = (await i.call('save', { name: 'data.json', content: { a: [1, 2], b: null }, as: 'json' }, ctx())) as FileRef;
  assert.equal(saved.mediaType, 'application/json');
  assert.deepEqual(await i.call('read', { file: saved, as: 'json' }, ctx()), { a: [1, 2], b: null });
  const bin = (await i.call('save', { name: 'x.bin', content: 'AAEC/w==', as: 'base64' }, ctx())) as FileRef;
  assert.equal(bin.size, 4);
  assert.equal(bin.mediaType, 'application/octet-stream');
  assert.equal(await i.call('read', { file: bin, as: 'base64' }, ctx()), 'AAEC/w==');
  await refuses(i.call('read', { file: bin, as: 'text' }, ctx()), /not text/);
  await refuses(i.call('read', { file: bin, as: 'records' }, ctx()), /not text|CSV/);
  await refuses(i.call('read', { file: saved, as: 'records' }, ctx()), /CSV/);
  await refuses(i.call('read', { file: ref, as: 'xml' }, ctx()), /as must be/);
});

test('files: save encodes per as, asks the person where to save, and returns null when cancelled', async () => {
  const s = store();
  const person = asks({
    answers: {
      saveFile: (req) => {
        const it = req.interaction;
        if (it.kind !== 'saveFile' || it.name.startsWith('cancel')) return { done: false };
        return { done: true, name: `chosen-${it.name}` };
      },
    },
  });
  const i = await connect(filesProvider({ store: s, interactions: person }), {}, appA);
  const ref = (await i.call('save', { name: 'report.csv', content: [{ a: 1, b: '=SUM(A1)' }, { a: 2, c: { x: 1 } }], as: 'records' }, ctx())) as FileRef;
  assert.equal(ref.name, 'chosen-report.csv');
  assert.equal(ref.mediaType, 'text/csv');
  assert.equal(await i.call('read', { file: ref }, ctx()), 'a,b,c\r\n1,\'=SUM(A1),\r\n2,,"{""x"":1}"\r\n');
  assert.equal(await i.call('save', { name: 'cancel.txt', content: 'x' }, ctx()), null);
  const md = (await i.call('save', { name: 'notes.md', content: '# hi' }, ctx())) as FileRef;
  assert.equal(md.mediaType, 'text/markdown');
  const typed = (await i.call('save', { name: 'a', content: 'x', mediaType: 'Text/Plain; charset=utf-8' }, ctx())) as FileRef;
  assert.equal(typed.mediaType, 'text/plain; charset=utf-8');
  assert.deepEqual(
    person.asked().slice(0, 2).map((a) => a.interaction),
    [
      { kind: 'saveFile', name: 'report.csv', mediaType: 'text/csv', size: 37, bytes: new TextEncoder().encode('a,b,c\r\n1,\'=SUM(A1),\r\n2,,"{""x"":1}"\r\n') },
      { kind: 'saveFile', name: 'cancel.txt', mediaType: 'text/plain', size: 1, bytes: new TextEncoder().encode('x') },
    ],
  );
  assert.deepEqual(s.handings(ref.id), [{ app: appA, person: 'alice', via: 'save' }]);
  // Tab-separated records are written when the name or media type says so.
  const tsv = (await i.call('save', { name: 'report.tsv', content: [{ a: 'x\ty', b: 2 }], as: 'records' }, ctx())) as FileRef;
  assert.equal(tsv.mediaType, 'text/tab-separated-values');
  assert.equal(await i.call('read', { file: tsv }, ctx()), 'a\tb\r\n"x\ty"\t2\r\n');
  assert.deepEqual(await i.call('read', { file: tsv, as: 'records' }, ctx()), [{ a: 'x\ty', b: '2' }]);
  for (const name of ['', '../etc/passwd', 'a/b', 'a\\b', '.', '..', 'a\u0000', 'x'.repeat(256)]) {
    await refuses(i.call('save', { name, content: 'x' }, ctx()), /name/);
  }
  await refuses(i.call('save', { name: 'a', content: 5 }, ctx()), /must be text/);
  await refuses(i.call('save', { name: 'a', content: 'not base64!', as: 'base64' }, ctx()), /base64/);
  await refuses(i.call('save', { name: 'a', content: 'x', mediaType: 'nonsense' }, ctx()), /media type/);
  await refuses(i.call('save', { name: 'a', content: { a: 1 }, as: 'records' }, ctx()), /list of objects/);
  const small = await connect(filesProvider({ store: new FileStore({ insecureIdsForTests: counter(), maxFileBytes: 4 }), interactions: person }));
  await refuses(small.call('save', { name: 'a', content: 'hello' }, ctx()), /larger than 4 bytes/);
});

test('files: save hands the content to the person\'s save interface, and the bytes that arrive are the bytes saved', async () => {
  const s = store();
  const arrived: Uint8Array[] = [];
  let cancel = false;
  const person = asks({
    answers: {
      saveFile: (req) => {
        if (req.interaction.kind !== 'saveFile') return { done: false };
        arrived.push(req.interaction.bytes);
        assert.equal(req.interaction.size, req.interaction.bytes.byteLength);
        return cancel ? { done: false } : { done: true, name: 'mine.bin' };
      },
    },
  });
  const i = await connect(filesProvider({ store: s, interactions: person }), {}, appA);
  const binary = new Uint8Array([0, 255, 1, 254, 137, 80, 78, 71, 13, 10, 26, 10]);
  const ref = (await i.call('save', { name: 'blob.bin', content: Buffer.from(binary).toString('base64'), as: 'base64' }, ctx())) as FileRef;
  assert.deepEqual([...arrived[0]!], [...binary]);
  assert.deepEqual([...s.resolve(ref.uri!, appA)!.bytes], [...binary], 'the stored copy is what the person was handed');
  assert.equal(ref.name, 'mine.bin');
  // The host's copy is its own: changing it changes nothing stored.
  arrived[0]!.fill(7);
  assert.equal(await i.call('read', { file: ref, as: 'base64' }, ctx()), Buffer.from(binary).toString('base64'));
  // Text arrives as the UTF-8 the file holds.
  const text = (await i.call('save', { name: 'note.txt', content: 'h\u00e9llo' }, ctx())) as FileRef;
  assert.deepEqual([...arrived[1]!], [...new TextEncoder().encode('h\u00e9llo')]);
  assert.equal(text.size, 6);
  // A cancelled save was handed the content and stores nothing.
  cancel = true;
  const before = s.list().length;
  assert.equal(await i.call('save', { name: 'gone.txt', content: 'secret' }, ctx()), null);
  assert.deepEqual([...arrived[2]!], [...new TextEncoder().encode('secret')]);
  assert.equal(s.list().length, before);
  // Content over the store's limit is never handed over.
  const small = asks({ answers: { saveFile: { done: true } } });
  const j = await connect(filesProvider({ store: new FileStore({ insecureIdsForTests: counter(), maxFileBytes: 4 }), interactions: small }));
  await refuses(j.call('save', { name: 'a', content: 'hello' }, ctx()), /larger than 4 bytes/);
  assert.deepEqual(small.asked(), []);
});

test('files: an instance cannot read another instance\'s file, whatever reference it presents', async () => {
  const s = store();
  const p = filesProvider({ store: s, interactions: picks(photo) });
  const a = await connect(p, {}, appA);
  const b = await connect(p, {}, appB);
  const aAgain = await connect(p, {}, appA);
  const [ref] = (await a.call('pick', {}, ctx())) as FileRef[];
  // Within the instance the reference is good for every person of it, as a reference kept in shared state shares the file.
  assert.equal(await aAgain.call('read', { file: ref, as: 'base64' }, ctx(bob)), 'iVBORw==');
  // Another instance may not, with a copied reference or a guessed one.
  await refuses(b.call('read', { file: ref, as: 'base64' }, ctx()), /not available/);
  await refuses(b.call('read', { file: { id: 'f-1', name: 'x', mediaType: 'image/png' } }, ctx()), /not available/);
  await refuses(b.call('read', { file: { id: 'f-99', name: 'x', mediaType: 'image/png' } }, ctx()), /not available/);
  // A forged uri on a real id is refused too.
  await refuses(a.call('read', { file: { ...ref!, uri: 'oad-file:other' } }, ctx()), /not available/);
  await refuses(a.call('read', { file: 'f-1' }, ctx()), /not available/);
  // The host can hand a file over explicitly.
  s.give(ref!.id, appB);
  assert.equal(await b.call('read', { file: ref, as: 'base64' }, ctx()), 'iVBORw==');
  // Host references and resolution.
  assert.equal(s.isHostReference(ref!.uri!, { app: appA }), true);
  assert.equal(s.isHostReference(ref!.uri!, { app: { id: 'com.example.c', instance: 'c' } }), false);
  assert.equal(s.isHostReference(ref!.uri!), false, 'with no app to answer for, nothing is a host reference');
  assert.equal(s.isHostReference('oad-file:f-404', { app: appA }), false);
  assert.equal(s.isHostReference('https://example.com/x.png', { app: appA }), false);
  assert.equal((s.resolve as (uri: string) => unknown)(ref!.uri!), undefined, 'without the app it draws, a renderer resolves nothing');
  assert.equal(s.resolve(ref!.uri!, appB)?.mediaType, 'image/png');
  assert.equal(s.resolve(ref!.uri!, { id: 'com.example.c', instance: 'c' }), undefined);
  assert.deepEqual([...s.resolve(ref!.uri!, appA)!.bytes], [137, 80, 78, 71]);
  assert.throws(() => new FileStore({ uriPrefix: 'https:' }), TypeError);
});

test('file store: as the host\'s file reference policy, a reference is good only on the instance it was issued to', async () => {
  const s = store();
  const p = filesProvider({ store: s, interactions: picks(photo) });
  // Two instances of one definition.
  const one: AppRef = { id: appA.id, instance: 'a-1' };
  const two: AppRef = { id: appA.id, instance: 'a-2' };
  const a = await connect(p, {}, one);
  const b = await connect(p, {}, two);
  const [ref] = (await a.call('pick', {}, ctx())) as FileRef[];
  const policy: FileRefPolicy = s;
  const shown = { uri: ref!.uri!, id: ref!.id };
  assert.equal(policy.accepts(shown, alice, one), true);
  assert.equal(policy.accepts({ uri: ref!.uri! }, agentFor(bob), one), true, 'within its instance, for anyone acting there');
  assert.equal(policy.accepts(shown, alice, two), false, 'a reference of instance a-1 offered on instance a-2');
  assert.equal(policy.accepts({ uri: ref!.uri! }, alice, two), false);
  assert.equal(policy.accepts(shown, alice, appB), false);
  // Every other check of the store says the same on the other instance.
  assert.equal(s.owns(ref, two), false);
  assert.equal(s.refFor(ref, two), undefined);
  assert.equal(s.refForUri(ref!.uri!, two), undefined);
  assert.equal(s.resolve(ref!.uri!, two), undefined);
  assert.equal(s.isHostReference(ref!.uri!, { app: two }), false);
  await refuses(b.call('read', { file: ref, as: 'base64' }, ctx()), /not available/);
  // A forged pairing, a uri the store never issued, and no instance at all are refused.
  assert.equal(policy.accepts({ uri: ref!.uri!, id: 'f-99' }, alice, one), false);
  assert.equal(policy.accepts({ uri: 'oad-file:f-404' }, alice, one), false);
  assert.equal(policy.accepts({ id: ref!.id } as never, alice, one), false);
  assert.equal((policy.accepts as (ref: unknown, principal: unknown) => boolean)(shown, alice), false, 'a caller that names no instance is refused');
  assert.equal(policy.accepts(shown, alice, { id: appA.id } as never), false);
  // A file the host gives to the other instance is issued to it as well.
  s.give(ref!.id, two);
  assert.equal(policy.accepts(shown, alice, two), true);
});

test('files: aborted calls and disposed connections are refused', async () => {
  const i = await connect(filesProvider({ store: store(), interactions: { ask: () => new Promise(() => {}) } }));
  await refuses(i.call('pick', {}, ctx(alice, aborted())), /cancelled/);
  const c = new AbortController();
  const pending = i.call('pick', {}, ctx(alice, c.signal));
  c.abort();
  await refuses(pending, /cancelled/);
  i.dispose?.();
  await refuses(i.call('save', { name: 'a', content: 'x' }, ctx()), /disconnected/);
  await refuses(i.call('rename', {}, ctx()), /disconnected/);
  const j = await connect(filesProvider({ store: store() }));
  await refuses(j.call('rename', {}, ctx()), /no operation/);
});

test('media: captures are taken by the person in the host\'s interface, go into the shared store, and cancel yields null', async () => {
  const s = store();
  const person = asks({
    answers: {
      capturePhoto: (req) => (req.interaction.kind === 'capturePhoto' && req.interaction.facing === 'front' ? { done: false } : { done: true, file: photo }),
      captureAudio: (req) => ({ done: true, file: { name: 'clip.m4a', mediaType: 'audio/mp4', bytes: new Uint8Array([req.interaction.kind === 'captureAudio' ? (req.interaction.maxDurationMs ?? 0) / 1000 : 0]) } }),
    },
  });
  const m = mediaProvider({ store: s, interactions: person });
  const files = filesProvider({ store: s });
  const cam = await connect(m, {}, appA, 'camera');
  const reader = await connect(files, {}, appA, 'files');
  const other = await connect(files, {}, appB, 'files');
  const shot = (await cam.call('capturePhoto', { facing: 'back' }, ctx())) as FileRef;
  assert.equal(shot.mediaType, 'image/png');
  assert.equal(await reader.call('read', { file: shot, as: 'base64' }, ctx()), 'iVBORw==');
  await refuses(other.call('read', { file: shot, as: 'base64' }, ctx()), /not available/);
  assert.deepEqual(s.handings(shot.id), [{ app: appA, person: 'alice', via: 'capture' }]);
  assert.equal(await cam.call('capturePhoto', { facing: 'front' }, ctx(carol)), null);
  assert.deepEqual(
    person.asked({ kind: 'capturePhoto' }).map((a) => [a.person.id, a.interaction]),
    [
      ['alice', { kind: 'capturePhoto', facing: 'back' }],
      ['carol', { kind: 'capturePhoto', facing: 'front' }],
    ],
  );
  const clip = (await cam.call('captureAudio', { maxDuration: 'PT30S' }, ctx(agentFor(bob)))) as FileRef;
  assert.equal(clip.mediaType, 'audio/mp4');
  assert.deepEqual(person.asked({ kind: 'captureAudio' })[0]!.interaction, { kind: 'captureAudio', maxDurationMs: 30000 });
  assert.deepEqual(person.asked({ kind: 'captureAudio' })[0]!.agent, { id: 'agent-1', name: 'Helper' });
  await refuses(cam.call('captureAudio', { maxDuration: 'thirty seconds' }, ctx()), /duration/);
  await refuses(cam.call('capturePhoto', { facing: 'up' }, ctx()), /facing/);
  const wrong = await connect(mediaProvider({ store: s, interactions: asks({ answers: { capturePhoto: { done: true, file: { name: 'x.txt', mediaType: 'text/plain', bytes: 'x' } } } }) }));
  await refuses(wrong.call('capturePhoto', {}, ctx()), /did not give a photo/);
  const empty = await connect(mediaProvider({ store: s, interactions: asks({ answers: { captureAudio: { done: true } } }) }));
  await refuses(empty.call('captureAudio', {}, ctx()), /did not give a recording/);
  // The placeholders are content a scripted person can give on purpose.
  const demo = await connect(mediaProvider({ store: s, interactions: asks({ answers: { capturePhoto: { done: true, file: placeholderPhoto() }, captureAudio: { done: true, file: placeholderRecording() } } }) }));
  assert.equal(((await demo.call('capturePhoto', {}, ctx())) as FileRef).mediaType, 'image/png');
  assert.equal(((await demo.call('captureAudio', {}, ctx())) as FileRef).mediaType, 'audio/wav');
  await refuses(demo.call('capturePhoto', {}, ctx(alice, aborted())), /cancelled/);
  // Without an interaction interface nothing is captured.
  const none = await connect(mediaProvider({ store: s }));
  assert.equal(((await refuses(none.call('capturePhoto', {}, ctx()), /no interface/)) as ProviderError).code, 'capability.unavailable');
  assert.equal(((await refuses(none.call('captureAudio', {}, ctx()), /no interface/)) as ProviderError).code, 'capability.unavailable');
});

test('share: needs content, checks urls and file ownership, and is completed by the person', async () => {
  const s = store();
  const own = s.add(photo, appA);
  const theirs = s.add(photo, appB);
  const person = asks({ answers: { share: (req) => (req.person.id === 'bob' ? { done: false } : { done: true }) } });
  const sp = shareProvider({ store: s, interactions: person, appName: () => 'Trip planner' });
  const i = await connect(sp, {}, appA, 'share');
  assert.equal(await i.call('send', { title: 'Look', text: 'hello', url: 'https://example.com/a?b=1', files: [own] }, ctx()), true);
  const asked = person.asked();
  assert.deepEqual(asked[0]!.interaction, { kind: 'share', title: 'Look', text: 'hello', url: 'https://example.com/a?b=1', files: [own] });
  assert.deepEqual(asked[0]!.app, { ...appA, name: 'Trip planner' });
  assert.equal(await i.call('send', { text: 'x' }, ctx(bob)), false, 'Bob cancelled');
  await refuses(i.call('send', {}, ctx()), /at least one/);
  await refuses(i.call('send', { title: 'only a title' }, ctx()), /at least one/);
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://user:pw@example.com', 'not a url']) {
    await refuses(i.call('send', { url }, ctx()), /web address/);
  }
  await refuses(i.call('send', { files: [theirs] }, ctx()), /not available/);
  await refuses(i.call('send', { files: [{ id: 'f-404', name: 'x', mediaType: 'image/png' }] }, ctx()), /not available/);
  const noStore = await connect(shareProvider({ interactions: person }));
  await refuses(noStore.call('send', { files: [own] }, ctx()), /cannot share files/);
  await refuses(i.call('send', { text: 'x' }, ctx(alice, aborted())), /cancelled/);
  await refuses(i.call('send', { text: 'x' }, ctx(agentFor(null))), /acts for no person/);
  const none = await connect(shareProvider());
  assert.equal(((await refuses(none.call('send', { text: 'x' }, ctx()), /no interface/)) as ProviderError).code, 'capability.unavailable');
});

test('share: a once key shares once per person and answers a repeat as the first; another input is refused', async () => {
  const person = asks({ answers: { share: { done: true } } });
  const i = await connect(shareProvider({ interactions: person, clock: new ManualClock() }), {}, appA, 'share');
  assert.equal(await i.call('send', { text: 'invite' }, ctx(alice, undefined, 'invite:1')), true);
  assert.equal(await i.call('send', { text: 'invite' }, ctx(alice, undefined, 'invite:1')), true);
  assert.equal(person.asked().length, 1, 'the person was asked once');
  // The effect is the person's: the same key for another person is their own effect.
  assert.equal(await i.call('send', { text: 'invite' }, ctx(bob, undefined, 'invite:1')), true);
  assert.equal(person.asked().length, 2);
  await refuses(i.call('send', { text: 'other' }, ctx(alice, undefined, 'invite:1')), /different input/);
  await refuses(i.call('send', { text: 'x' }, ctx(alice, undefined, '')), /once key/);
  await refuses(i.call('send', { text: 'x' }, ctx(alice, undefined, 'k'.repeat(201))), /once key/);
  // Without a key every call is its own effect.
  await i.call('send', { text: 'invite' }, ctx());
  await i.call('send', { text: 'invite' }, ctx());
  assert.equal(person.asked().length, 4);
});

test('clipboard: each person has their own clipboard; a call for one never reads or changes another\'s', async () => {
  const cb = clipboardProvider();
  const a = await connect(cb, {}, appA);
  const b = await connect(cb, {}, appB);
  assert.equal(await a.call('read', {}, ctx()), null);
  assert.equal(await a.call('write', { text: 'copied' }, ctx()), true);
  // Alice's clipboard is hers in every app, as her device's is.
  assert.equal(await b.call('read', {}, ctx()), 'copied');
  assert.equal(await a.call('read', {}, ctx(agentFor(alice))), 'copied', 'an agent acting for Alice reads what Alice may');
  // Bob and Carol, on the same instance, see nothing of it.
  assert.equal(await a.call('read', {}, ctx(bob)), null);
  assert.equal(await a.call('write', { text: 'bob' }, ctx(bob)), true);
  assert.equal(await a.call('write', { text: 'carol' }, ctx(appFor(carol))), true);
  assert.equal(await a.call('read', {}, ctx()), 'copied');
  assert.equal(cb.text('alice'), 'copied');
  assert.equal(cb.text('bob'), 'bob');
  assert.equal(cb.text('carol'), 'carol');
  await refuses(a.call('read', {}, ctx(agentFor(null))), /acts for no person/);
  await refuses(a.call('write', {}, ctx()), /text/);
  await refuses(a.call('write', { text: 5 }, ctx()), /text/);
  await refuses(a.call('read', { what: 'x' }, ctx()), /does not take/);
  await refuses(a.call('write', { text: 'x' }, ctx(alice, aborted())), /cancelled/);
  const small = await connect(clipboardProvider({ maxText: 3 }));
  await refuses(small.call('write', { text: 'four' }, ctx()), /longer/);
  // At most maxPeople clipboards are kept.
  const few = clipboardProvider({ maxPeople: 2 });
  const f = await connect(few);
  for (const p of [alice, bob, carol]) await f.call('write', { text: p.id }, ctx(p));
  assert.deepEqual([few.text('alice'), few.text('bob'), few.text('carol')], [null, 'bob', 'carol']);
  const seen: string[] = [];
  const host = await connect(
    clipboardProvider({
      clipboard: {
        read: () => {
          throw new Error('permission denied for /dev/clipboard');
        },
        write: (_text, c) => {
          seen.push(c.person.id);
          return false;
        },
      },
    }),
  );
  assert.equal(await host.call('write', { text: 'x' }, ctx(bob)), false);
  assert.deepEqual(seen, ['bob'], 'the host clipboard is told whose it is');
  const e = await refuses(host.call('read', {}, ctx()), /could not be read/);
  assert.ok(!e.message.includes('/dev'));
});

test('file store: ids and uris are unguessable by default (at least 128 random bits)', () => {
  const s = new FileStore({ clock: new ManualClock() });
  const seen = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const ref = s.add({ name: 'a.txt', mediaType: 'text/plain', bytes: 'x' }, appA);
    assert.match(ref.id, /^[A-Za-z0-9_-]{22,}$/);
    assert.match(ref.uri!, /^oad-file:[A-Za-z0-9_-]{22,}$/);
    assert.ok(!seen.has(ref.id) && !seen.has(ref.uri!));
    seen.add(ref.id);
    seen.add(ref.uri!);
  }
});

test('file store: changes are reported, a kept file comes back with its id, uri and owners, and bad records are refused', () => {
  const s = store();
  const changes: unknown[] = [];
  const stop = s.onChange((c) => changes.push(c));
  const ref = s.add(photo, appA);
  assert.equal(s.give(ref.id, appB), true);
  assert.equal(s.give(ref.id, appB), true, 'giving again changes nothing');
  assert.deepEqual(changes, [{ kind: 'added', id: ref.id }, { kind: 'given', id: ref.id }]);
  const kept = s.exportFile(ref.id)!;
  assert.deepEqual(
    { ...kept, bytes: [...kept.bytes] },
    {
      id: ref.id,
      uri: ref.uri,
      name: 'cat.png',
      mediaType: 'image/png',
      created: kept.created,
      owners: [appA, appB],
      handed: [
        { app: appA, person: null, via: 'host' },
        { app: appB, person: null, via: 'host' },
      ],
      bytes: [137, 80, 78, 71],
    },
  );
  assert.equal(s.exportFile('nothing'), undefined);
  assert.equal(s.delete(ref.id), true);
  assert.deepEqual(changes.at(-1), { kind: 'deleted', id: ref.id });
  stop();

  const again = store();
  const heard: unknown[] = [];
  again.onChange((c) => heard.push(c));
  assert.deepEqual(again.restore(kept), ref);
  assert.deepEqual(heard, [], 'restoring is not a change');
  assert.deepEqual(again.refForUri(ref.uri!, appB), ref);
  assert.equal(again.refForUri(ref.uri!, { id: 'com.example.c', instance: 'c-1' }), undefined, 'only the owners');
  assert.equal(again.resolve(ref.uri!, appA)?.name, 'cat.png');
  assert.throws(() => again.restore(kept), /already holds/);
  assert.throws(() => again.restore({ ...kept, id: 'other', uri: 'https://example.com/x' }), /uri/);
  assert.throws(() => again.restore({ ...kept, id: '../x', uri: 'oad-file:zz' }), /id/);
  assert.throws(() => again.restore({ ...kept, id: 'n', uri: 'oad-file:n', name: '../etc/passwd' }), /file name/);
  assert.throws(() => again.restore({ ...kept, id: 'n', uri: 'oad-file:n', owners: [] }), /owners/);
  assert.throws(() => again.restore({ ...kept, id: 'n', uri: 'oad-file:n', owners: [{ id: 1 } as never] }), /owner/);
  assert.throws(() => again.restore({ ...kept, id: 'n', uri: 'oad-file:n', bytes: 'text' as never }), /content/);
  assert.throws(() => again.restore({ ...kept, id: 'n', uri: 'oad-file:n', created: 'yesterday' }), /creation/);
  assert.throws(() => again.restore({ ...kept, id: 'n', uri: 'oad-file:n', handed: [{ app: { id: 'x', instance: 'y' }, person: 'alice', via: 'pick' }] }), /not an owner/);
  assert.throws(() => again.restore({ ...kept, id: 'n', uri: 'oad-file:n', handed: [{ app: appA, person: 'alice', via: 'stolen' as never }] }), /not known/);
  // Who handed a file over survives the round trip.
  const handed = store();
  const r = handed.add(photo, appA, { person: { id: 'alice', name: 'Alice' }, via: 'pick' });
  const back = store();
  back.restore(handed.exportFile(r.id)!);
  assert.deepEqual(back.handings(r.id), [{ app: appA, person: 'alice', via: 'pick' }]);
});

test('file store: files are bounded per instance and per person within it', () => {
  const s = new FileStore({ insecureIdsForTests: counter('f'), clock: new ManualClock(), maxFilesPerInstance: 4, maxFilesPerPerson: 2 });
  const small: FileContent = { name: 'a.txt', mediaType: 'text/plain', bytes: 'x' };
  s.add(small, appA, { person: 'alice' });
  s.add(small, appA, { person: 'alice' });
  assert.throws(() => s.add(small, appA, { person: 'alice' }), /most files allowed \(2\)/);
  // Another person, and the same person in another instance, have room of their own.
  s.add(small, appA, { person: 'bob' });
  s.add(small, appB, { person: 'alice' });
  const last = s.add(small, appA);
  assert.throws(() => s.add(small, appA, { person: 'carol' }), /this app already holds the most files allowed \(4\)/);
  assert.throws(() => s.give(s.add(small, appB).id, appA), /most files/);
  // Deleting a file makes room again.
  s.delete(last.id);
  s.add(small, appA, { person: 'carol' });
  assert.throws(() => s.add(small, appA, { via: 'stolen' as never }), /not known/);
});

test('files: three people on one instance each pick their own files; none is asked for another, and each is bounded on their own', async () => {
  const s = new FileStore({ insecureIdsForTests: counter('f'), clock: new ManualClock(), maxFilesPerPerson: 1 });
  const own: Record<string, FileContent> = {
    alice: { name: 'alice.txt', mediaType: 'text/plain', bytes: 'from alice' },
    bob: { name: 'bob.txt', mediaType: 'text/plain', bytes: 'from bob' },
    carol: { name: 'carol.txt', mediaType: 'text/plain', bytes: 'from carol' },
  };
  const person = asks({ answers: { pickFiles: (req) => ({ done: true, files: [own[req.person.id]!] }) } });
  const i = await connect(filesProvider({ store: s, interactions: person }), {}, appA);
  const got: Record<string, string> = {};
  for (const p of [alice, bob, appFor(carol)]) {
    const [ref] = (await i.call('pick', {}, ctx(p))) as FileRef[];
    got[ref!.name] = String(await i.call('read', { file: ref }, ctx(p)));
  }
  assert.deepEqual(got, { 'alice.txt': 'from alice', 'bob.txt': 'from bob', 'carol.txt': 'from carol' });
  assert.deepEqual(person.asked().map((a) => a.person.id), ['alice', 'bob', 'carol']);
  assert.deepEqual(
    s.list().map((f) => s.handings(f.id)[0]!.person),
    ['alice', 'bob', 'carol'],
  );
  // Each has used their own allowance; Alice's second file is refused without touching Bob's or Carol's.
  await refuses(i.call('pick', {}, ctx(agentFor(alice))), /most files allowed \(1\)/);
  // In another instance the same person has an allowance of their own.
  const j = await connect(filesProvider({ store: s, interactions: person }), {}, appB);
  assert.equal(((await j.call('pick', {}, ctx(alice))) as FileRef[]).length, 1);
});

test('file store: the host\'s check is asked before every way a file enters an instance, and a refusal stores and counts nothing', async () => {
  const told: string[] = [];
  let refuse = (_via: string): boolean => false;
  const s = new FileStore({
    insecureIdsForTests: counter('f'),
    clock: new ManualClock(),
    maxFileBytes: 64,
    maxFilesPerInstance: 8,
    check: (entry) => {
      told.push(`${entry.via} ${entry.person ?? 'nobody'} ${entry.app.instance} ${entry.size}`);
      if (refuse(entry.via)) throw new Error('the room kept for others is used up');
    },
  });
  const two = { name: 'two.txt', mediaType: 'text/plain', bytes: 'two' };
  const person = asks({ answers: { pickFiles: { done: true, files: [photo, two] }, saveFile: { done: true }, capturePhoto: { done: true, file: photo } } });
  const files = await connect(filesProvider({ store: s, interactions: person }), {}, appA);
  const cam = await connect(mediaProvider({ store: s, interactions: person }), {}, appA, 'camera');
  const picked = (await files.call('pick', { accept: ['any'], multiple: true }, ctx())) as FileRef[];
  assert.equal(picked.length, 2);
  await files.call('save', { name: 'a.txt', content: 'hi' }, ctx(bob));
  await cam.call('capturePhoto', {}, ctx(carol));
  const handed = s.add({ name: 'h.txt', mediaType: 'text/plain', bytes: 'h' }, appA);
  s.give(handed.id, appB, { person: 'alice' });
  s.give(handed.id, appB, { person: 'alice' });
  assert.deepEqual(told, ['pick alice a-1 4', 'pick alice a-1 3', 'save bob a-1 2', 'capture carol a-1 4', 'host nobody a-1 1', 'pick alice b-1 1'], 'once for each file entering an instance; a give to an instance that already reads it is not asked again');

  // A file the store's own limits refuse is never put to the check.
  told.length = 0;
  assert.throws(() => s.add({ name: 'big.txt', mediaType: 'text/plain', bytes: 'x'.repeat(65) }, appA), /larger than 64 bytes/);
  assert.deepEqual(told, []);

  // A refusal: the store fails with the check's words, and nothing is stored or counted, on every path.
  const held = s.list().map((f) => f.id);
  refuse = () => true;
  assert.throws(() => s.add({ name: 'r.txt', mediaType: 'text/plain', bytes: 'r' }, appA, { person: 'bob' }), (e: unknown) => e instanceof ProviderError && e.message === 'the room kept for others is used up');
  await refuses(files.call('save', { name: 'b.txt', content: 'hi' }, ctx(bob)), /room kept for others is used up/);
  await refuses(cam.call('capturePhoto', {}, ctx(carol)), /room kept for others is used up/);
  assert.throws(() => s.give(handed.id, { id: 'com.example.c', instance: 'c-1' }, { person: 'bob' }), /room kept for others is used up/);
  assert.deepEqual(s.handings(handed.id).map((h) => h.app.instance), ['a-1', 'b-1']);
  // A pick of several is all or nothing: the first file was let in, the second refused, and neither is kept.
  let n = 0;
  refuse = (via) => via === 'pick' && ++n === 2;
  await refuses(files.call('pick', { accept: ['any'], multiple: true }, ctx()), /room kept for others is used up/);
  assert.deepEqual(s.list().map((f) => f.id), held, 'nothing was stored');
  // Nothing was counted either: the instance still has room for exactly the files it had room for.
  refuse = () => false;
  for (let i = held.filter((id) => s.handings(id).some((h) => h.app.instance === 'a-1')).length; i < 8; i++) s.add({ name: 'f.txt', mediaType: 'text/plain', bytes: 'f' }, appA);
  assert.throws(() => s.add({ name: 'f.txt', mediaType: 'text/plain', bytes: 'f' }, appA), /most files allowed \(8\)/);
});

test('file store: the host\'s check is asked for a file a sample produces for the person of the call', async () => {
  const { check } = await import('@openappdefinition/core');
  const { join } = await import('node:path');
  const { exampleRegistry, readJson, repo } = await import('./helpers.ts');
  const { providersFor } = await import('../src/index.ts');
  const linked = check(readJson(join(repo, 'examples/site-inspection/site-inspection.oad.json')), exampleRegistry()).linked!;
  const sample = readJson(join(repo, 'examples/site-inspection/sample-data.json'));
  const told: string[] = [];
  const s = new FileStore({ clock: new ManualClock(), check: (e) => {
    told.push(`${e.via} ${e.person}`);
    throw new Error('no room for you');
  } });
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter('n'), sample, files: s, interactions: scriptedInteractions({ answers: { capturePhoto: { done: true } } }) });
  const camera = set.providers.find((p) => p.contract === 'org.openappdefinition.core:media')!;
  const instance = await camera.connect({}, { app: appA, alias: 'camera' });
  await refuses(instance.call('capturePhoto', { facing: 'back' }, ctx(bob)), /no room for you/);
  assert.deepEqual(told, ['sample bob']);
  assert.equal(s.list().length, 0);
});

test('the app’s name a person is shown when asked to share is the default language’s text of a name written as a reference, the same for every session', async () => {
  const definition = {
    oad: '0.2',
    id: 'com.example.trips',
    version: '1.0.0',
    meta: { name: "=t('appName')" },
    localization: { default: 'en', strings: { en: { appName: 'Trip planner' }, ar: { appName: 'مخطط الرحلات' } } },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { share: { contract: 'core:share' } },
  };
  const { check } = await import('@openappdefinition/core');
  const { exampleRegistry } = await import('./helpers.ts');
  const { providersFor } = await import('../src/index.ts');
  const checked = check(definition as never, exampleRegistry());
  assert.ok(checked.linked !== undefined, JSON.stringify(checked.diagnostics.filter((d) => d.severity === 'error')));
  const person = asks({ answers: { share: { done: true } } });
  const set = providersFor(checked.linked, { clock: new ManualClock(), newId: counter('n'), interactions: person });
  const share = set.providers.find((p) => p.contract === 'org.openappdefinition.core:share')!;
  const instance = await share.connect({}, { app: appA, alias: 'share' });
  assert.equal(await instance.call('send', { text: 'hello' }, ctx()), true);
  assert.equal(person.asked()[0]!.app?.name, 'Trip planner');
});
