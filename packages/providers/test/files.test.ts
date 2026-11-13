import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualClock } from '@openappdefinition/runtime';
import { FileStore, clipboardProvider, filesProvider, mediaProvider, shareProvider } from '../src/index.ts';
import type { FileContent, FileRef } from '../src/index.ts';
import { aborted, alice, appA, appB, connect, counter, ctx, refuses } from './helpers.ts';

function store(): FileStore {
  return new FileStore({ newId: counter('f'), clock: new ManualClock() });
}

const csv: FileContent = { name: 'people.csv', mediaType: 'text/csv', bytes: 'name,age,"note, quoted"\r\nAda,36,"said ""hi"""\nBo,,\n\n' };
const photo: FileContent = { name: 'cat.png', mediaType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) };

test('files: pick asks the picker, filters by kind and count, and stores what was chosen', async () => {
  const s = store();
  const asked: unknown[] = [];
  const p = filesProvider({
    store: s,
    pick: (req) => {
      asked.push({ accept: req.accept, multiple: req.multiple, app: req.app, alias: req.alias, principal: req.principal.id });
      return [csv, photo];
    },
  });
  const i = await connect(p, {}, appA, 'files');
  const one = (await i.call('pick', {}, ctx())) as FileRef[];
  assert.equal(one.length, 1);
  assert.deepEqual(one[0], { id: 'f-1', name: 'people.csv', mediaType: 'text/csv', size: 52, uri: 'oad-file:f-2' });
  const images = (await i.call('pick', { accept: ['image'], multiple: true }, ctx())) as FileRef[];
  assert.deepEqual(images.map((f) => f.name), ['cat.png']);
  assert.deepEqual(asked[0], { accept: ['any'], multiple: false, app: appA, alias: 'files', principal: 'alice' });
  await refuses(i.call('pick', { accept: ['executable'] }, ctx()), /accept/);
  await refuses(i.call('pick', { accept: [] }, ctx()), /accept/);
  await refuses(i.call('pick', { multiple: 'yes' }, ctx()), /true or false/);

  const cancelling = await connect(filesProvider({ store: s, pick: () => null }));
  assert.deepEqual(await cancelling.call('pick', {}, ctx()), []);
  const broken = await connect(
    filesProvider({
      store: s,
      pick: () => {
        throw new Error('/Users/alice/Documents/private.txt not readable');
      },
    }),
  );
  const e = await refuses(broken.call('pick', {}, ctx()), /could not be chosen/);
  assert.ok(!e.message.includes('alice/Documents'));
  // The default picker offers the host's sample files.
  const demo = await connect(filesProvider({ store: s, pickable: [photo, csv] }));
  assert.deepEqual(((await demo.call('pick', { accept: ['spreadsheet'] }, ctx())) as FileRef[]).map((f) => f.name), ['people.csv']);
  assert.deepEqual(await (await connect(filesProvider({ store: s }))).call('pick', {}, ctx()), []);
});

test('files: read returns text, json, records and base64', async () => {
  const s = store();
  const i = await connect(filesProvider({ store: s, pick: () => [csv] }), {}, appA);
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

test('files: save encodes per as, asks where to save, and returns null when cancelled', async () => {
  const s = store();
  const asked: string[] = [];
  const i = await connect(
    filesProvider({
      store: s,
      save: (req) => {
        asked.push(`${req.name} ${req.mediaType} ${req.size}`);
        return req.name.startsWith('cancel') ? false : { name: `chosen-${req.name}` };
      },
    }),
    {},
    appA,
  );
  const ref = (await i.call('save', { name: 'report.csv', content: [{ a: 1, b: '=SUM(A1)' }, { a: 2, c: { x: 1 } }], as: 'records' }, ctx())) as FileRef;
  assert.equal(ref.name, 'chosen-report.csv');
  assert.equal(ref.mediaType, 'text/csv');
  assert.equal(await i.call('read', { file: ref }, ctx()), 'a,b,c\r\n1,\'=SUM(A1),\r\n2,,"{""x"":1}"\r\n');
  assert.equal(await i.call('save', { name: 'cancel.txt', content: 'x' }, ctx()), null);
  const md = (await i.call('save', { name: 'notes.md', content: '# hi' }, ctx())) as FileRef;
  assert.equal(md.mediaType, 'text/markdown');
  const typed = (await i.call('save', { name: 'a', content: 'x', mediaType: 'Text/Plain; charset=utf-8' }, ctx())) as FileRef;
  assert.equal(typed.mediaType, 'text/plain; charset=utf-8');
  assert.deepEqual(asked.slice(0, 2), ['report.csv text/csv 37', 'cancel.txt text/plain 1']);
  for (const name of ['', '../etc/passwd', 'a/b', 'a\\b', '.', '..', 'a\u0000', 'x'.repeat(256)]) {
    await refuses(i.call('save', { name, content: 'x' }, ctx()), /name/);
  }
  await refuses(i.call('save', { name: 'a', content: 5 }, ctx()), /must be text/);
  await refuses(i.call('save', { name: 'a', content: 'not base64!', as: 'base64' }, ctx()), /base64/);
  await refuses(i.call('save', { name: 'a', content: 'x', mediaType: 'nonsense' }, ctx()), /media type/);
  await refuses(i.call('save', { name: 'a', content: { a: 1 }, as: 'records' }, ctx()), /list of objects/);
  const small = await connect(filesProvider({ store: new FileStore({ newId: counter(), maxFileBytes: 4 }) }));
  await refuses(small.call('save', { name: 'a', content: 'hello' }, ctx()), /larger than 4 bytes/);
});

test('files: an instance cannot read another instance\'s file, whatever reference it presents', async () => {
  const s = store();
  const p = filesProvider({ store: s, pick: () => [photo] });
  const a = await connect(p, {}, appA);
  const b = await connect(p, {}, appB);
  const aSession2 = await connect(p, {}, appA);
  const [ref] = (await a.call('pick', {}, ctx())) as FileRef[];
  // Another session of the same instance may read it.
  assert.equal(await aSession2.call('read', { file: ref, as: 'base64' }, ctx()), 'iVBORw==');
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
  assert.equal(s.isHostReference(ref!.uri!), true);
  assert.equal(s.isHostReference('oad-file:f-404'), false);
  assert.equal(s.isHostReference('https://example.com/x.png'), false);
  assert.equal(s.resolve(ref!.uri!)?.mediaType, 'image/png');
  assert.equal(s.resolve(ref!.uri!, { id: 'com.example.c', instance: 'c' }), undefined);
  assert.deepEqual([...s.resolve(ref!.uri!, appA)!.bytes], [137, 80, 78, 71]);
  assert.throws(() => new FileStore({ uriPrefix: 'https:' }), TypeError);
});

test('files: aborted calls and disposed connections are refused', async () => {
  const i = await connect(filesProvider({ store: store(), pick: () => new Promise(() => {}) }));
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

test('media: captures go into the shared store, cancel yields null, wrong content is refused', async () => {
  const s = store();
  const facing: string[] = [];
  const m = mediaProvider({
    store: s,
    camera: (req) => {
      facing.push(req.facing);
      return req.facing === 'front' ? null : photo;
    },
    microphone: (req) => ({ name: 'clip.m4a', mediaType: 'audio/mp4', bytes: new Uint8Array([String(req.maxDurationMs ?? 0).length]) }),
  });
  const files = filesProvider({ store: s });
  const cam = await connect(m, {}, appA, 'camera');
  const reader = await connect(files, {}, appA, 'files');
  const other = await connect(files, {}, appB, 'files');
  const shot = (await cam.call('capturePhoto', { facing: 'back' }, ctx())) as FileRef;
  assert.equal(shot.mediaType, 'image/png');
  assert.equal(await reader.call('read', { file: shot, as: 'base64' }, ctx()), 'iVBORw==');
  await refuses(other.call('read', { file: shot, as: 'base64' }, ctx()), /not available/);
  assert.equal(await cam.call('capturePhoto', { facing: 'front' }, ctx()), null);
  assert.deepEqual(facing, ['back', 'front']);
  const clip = (await cam.call('captureAudio', { maxDuration: 'PT30S' }, ctx())) as FileRef;
  assert.equal(clip.mediaType, 'audio/mp4');
  await refuses(cam.call('captureAudio', { maxDuration: 'thirty seconds' }, ctx()), /duration/);
  await refuses(cam.call('capturePhoto', { facing: 'up' }, ctx()), /facing/);
  const wrong = await connect(mediaProvider({ store: s, camera: () => ({ name: 'x.txt', mediaType: 'text/plain', bytes: 'x' }) }));
  await refuses(wrong.call('capturePhoto', {}, ctx()), /did not give a photo/);
  // The defaults capture placeholder content.
  const demo = await connect(mediaProvider({ store: s }));
  assert.equal(((await demo.call('capturePhoto', {}, ctx())) as FileRef).mediaType, 'image/png');
  assert.equal(((await demo.call('captureAudio', {}, ctx())) as FileRef).mediaType, 'audio/wav');
  await refuses(demo.call('capturePhoto', {}, ctx(alice, aborted())), /cancelled/);
});

test('share: needs content, checks urls and file ownership, and reports completion', async () => {
  const s = store();
  const own = s.add(photo, appA);
  const theirs = s.add(photo, appB);
  const sp = shareProvider({ store: s });
  const i = await connect(sp, {}, appA, 'share');
  assert.equal(await i.call('send', { title: 'Look', text: 'hello', url: 'https://example.com/a?b=1', files: [own] }, ctx()), true);
  assert.deepEqual(sp.shared().map((r) => [r.title, r.text, r.url, r.files?.map((f) => f.id)]), [['Look', 'hello', 'https://example.com/a?b=1', [own.id]]]);
  await refuses(i.call('send', {}, ctx()), /at least one/);
  await refuses(i.call('send', { title: 'only a title' }, ctx()), /at least one/);
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://user:pw@example.com', 'not a url']) {
    await refuses(i.call('send', { url }, ctx()), /web address/);
  }
  await refuses(i.call('send', { files: [theirs] }, ctx()), /not available/);
  await refuses(i.call('send', { files: [{ id: 'f-404', name: 'x', mediaType: 'image/png' }] }, ctx()), /not available/);
  const noStore = await connect(shareProvider());
  await refuses(noStore.call('send', { files: [own] }, ctx()), /cannot share files/);
  const declined = await connect(shareProvider({ share: () => false }));
  assert.equal(await declined.call('send', { text: 'x' }, ctx()), false);
  await refuses(i.call('send', { text: 'x' }, ctx(alice, aborted())), /cancelled/);
});

test('clipboard: write then read, with a host clipboard or the in-memory default', async () => {
  const cb = clipboardProvider();
  const a = await connect(cb, {}, appA);
  const b = await connect(cb, {}, appB);
  assert.equal(await a.call('read', {}, ctx()), null);
  assert.equal(await a.call('write', { text: 'copied' }, ctx()), true);
  // One device, one clipboard.
  assert.equal(await b.call('read', {}, ctx()), 'copied');
  assert.equal(cb.text(), 'copied');
  await refuses(a.call('write', {}, ctx()), /text/);
  await refuses(a.call('write', { text: 5 }, ctx()), /text/);
  await refuses(a.call('read', { what: 'x' }, ctx()), /does not take/);
  await refuses(a.call('write', { text: 'x' }, ctx(alice, aborted())), /cancelled/);
  const small = await connect(clipboardProvider({ maxText: 3 }));
  await refuses(small.call('write', { text: 'four' }, ctx()), /longer/);
  const host = await connect(
    clipboardProvider({
      clipboard: {
        read: () => {
          throw new Error('permission denied for /dev/clipboard');
        },
        write: () => false,
      },
    }),
  );
  assert.equal(await host.call('write', { text: 'x' }, ctx()), false);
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
  assert.deepEqual({ ...kept, bytes: [...kept.bytes] }, { id: ref.id, uri: ref.uri, name: 'cat.png', mediaType: 'image/png', created: kept.created, owners: [appA, appB], bytes: [137, 80, 78, 71] });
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
});
