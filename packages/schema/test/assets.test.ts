import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDocument } from '../src/index.ts';

const digest = `sha256-${'A'.repeat(43)}`;

function withAssets(assets: unknown): Record<string, unknown> {
  return { oad: '0.2', id: 'com.example.pictures', version: '1.0.0', meta: { name: 'Pictures', description: 'Shows pictures.' }, assets };
}

function issues(assets: unknown): string[] {
  return validateDocument('definition', withAssets(assets)).issues.map((i) => `${i.pointer} ${i.keyword}`);
}

test('an asset entry of every allowed shape validates', () => {
  for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) assert.deepEqual(issues({ logo: { type, digest } }), [], type);
  assert.deepEqual(issues({}), []);
  assert.deepEqual(issues({
    logo: { type: 'image/png', digest, data: 'iVBORw0KGgo=', width: 1, height: 4096, source: 'HTTPS://pictures.example/logo.png?size=1#top', credit: `${'x'.repeat(299)}é` },
    a1: { type: 'image/gif', digest, data: '' },
    [`a${'b'.repeat(63)}`]: { type: 'image/gif', digest, data: 'R0lGOA==' },
  }), []);
});

test('base64 data is checked for its one form', () => {
  const good = ['', 'QQ==', 'QUI=', 'QUJD', 'AAAAQQ==', 'AA+/'];
  const bad = ['Q', 'QQ', 'QQ=', 'QR==', 'QUJ=', 'QUJD\n', 'QU JD', 'QU-_', 'Q=JD', '=QUJ', 'QUJDQ==='];
  for (const data of good) assert.deepEqual(issues({ logo: { type: 'image/png', digest, data } }), [], data);
  for (const data of bad) assert.deepEqual(issues({ logo: { type: 'image/png', digest, data } }), ['/assets/logo/data pattern'], JSON.stringify(data));
  const message = validateDocument('definition', withAssets({ logo: { type: 'image/png', digest, data: 'QR==' } })).issues[0]!.message;
  assert.ok(!message.includes('QR=='), 'the message does not repeat the data');
});

test('the data of the largest asset is checked in bounded time, broken at its end or not', () => {
  const long = 'QUJD'.repeat(350_000);
  const began = performance.now();
  assert.deepEqual(issues({ logo: { type: 'image/png', digest, data: long } }), []);
  assert.deepEqual(issues({ logo: { type: 'image/png', digest, data: `${long}Q` } }), ['/assets/logo/data pattern']);
  assert.deepEqual(issues({ logo: { type: 'image/png', digest, data: `${long.slice(0, -1)}\n` } }), ['/assets/logo/data pattern']);
  assert.ok(performance.now() - began < 3000, 'three checks of 1.4 million characters take under three seconds');
});

test('asset names and members are checked', () => {
  const entry = { type: 'image/png', digest };
  assert.ok(issues({ Logo: entry }).length > 0);
  assert.ok(issues({ null: entry }).length > 0);
  assert.ok(issues({ [`a${'b'.repeat(64)}`]: entry }).length > 0);
  assert.ok(issues({ 'hero-photo': entry }).length > 0);
  assert.ok(issues([entry]).length > 0);
  assert.deepEqual(issues({ logo: { ...entry, type: 'image/svg+xml' } }), ['/assets/logo/type enum']);
  assert.deepEqual(issues({ logo: { type: 'image/png' } }), ['/assets/logo required']);
  assert.deepEqual(issues({ logo: { digest } }), ['/assets/logo required']);
  assert.deepEqual(issues({ logo: { ...entry, digest: 'sha256-short' } }), ['/assets/logo/digest pattern']);
  assert.deepEqual(issues({ logo: { ...entry, alt: 'A logo.' } }), ['/assets/logo/alt additionalProperties']);
  assert.deepEqual(issues({ logo: { ...entry, width: 0 } }), ['/assets/logo/width minimum']);
  assert.deepEqual(issues({ logo: { ...entry, height: 4097 } }), ['/assets/logo/height maximum']);
  assert.deepEqual(issues({ logo: { ...entry, width: 2.5 } }), ['/assets/logo/width type']);
  assert.deepEqual(issues({ logo: { ...entry, source: 'ftp://pictures.example/logo.png' } }), ['/assets/logo/source pattern']);
  assert.deepEqual(issues({ logo: { ...entry, source: 'https://' } }), ['/assets/logo/source pattern']);
  assert.deepEqual(issues({ logo: { ...entry, source: 'https://pictures.example/a b.png' } }), ['/assets/logo/source pattern']);
  assert.deepEqual(issues({ logo: { ...entry, credit: '' } }), ['/assets/logo/credit minLength']);
  assert.deepEqual(issues({ logo: { ...entry, credit: 'x'.repeat(301) } }), ['/assets/logo/credit maxLength']);
  for (const brk of ['\n', '\r', ' ', ' ']) assert.deepEqual(issues({ logo: { ...entry, credit: `By A.${brk}CC0` } }), ['/assets/logo/credit pattern']);
});
