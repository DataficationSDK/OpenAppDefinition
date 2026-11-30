/**
 * The visitor's time zone and locale, read once from the browser, reach both
 * the runtime host (`env.timezone`, `env.locale`, and so `env.today`) and the
 * painter, on every page of this package that runs an app for a visitor:
 * the playground and the gallery. A listed sample and the gallery are given
 * the samples' own locale in place of the visitor's.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Host, ManualClock } from '@openappdefinition/runtime';
import { pagePlace } from '../src/index.ts';
import { pkg } from './helpers.ts';
import { OWN, SAMPLE_LOCALE, SAMPLE_ORDER, samplePlace } from '../playground/samples.ts';

test('the place is the zone and the locale the browser gives', () => {
  const place = pagePlace();
  assert.equal(place.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(place.locale, Intl.getCanonicalLocales(navigator.language)[0]);
});

test('a browser that gives no zone or locale, or gives one that is not usable, leaves the runtime defaults', () => {
  const format = Intl.DateTimeFormat;
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const [zone, language] of [[undefined, undefined], ['', ''], ['Nowhere/Atlantis', 'not a tag!']] as const) {
      const fake = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
        const f = new format(...args);
        return Object.assign(Object.create(f), { resolvedOptions: () => ({ ...f.resolvedOptions(), timeZone: zone }) });
      } as unknown as typeof Intl.DateTimeFormat;
      // Only the reading of the page's own zone is changed; checking a zone still uses the real formatter.
      Intl.DateTimeFormat = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
        return args.length === 0 ? new fake() : new format(...args);
      } as unknown as typeof Intl.DateTimeFormat;
      Object.defineProperty(globalThis, 'navigator', { value: language === undefined ? undefined : { language }, configurable: true });
      assert.deepEqual(pagePlace(), { timeZone: 'UTC', locale: 'en-US' }, `zone ${String(zone)}, language ${String(language)}`);
    }
    Intl.DateTimeFormat = function () {
      throw new Error('no Intl');
    } as unknown as typeof Intl.DateTimeFormat;
    assert.deepEqual(pagePlace().timeZone, 'UTC', 'a formatter that throws');
  } finally {
    Intl.DateTimeFormat = format;
    if (nav !== undefined) Object.defineProperty(globalThis, 'navigator', nav);
  }
});

test('a host given the place counts env.today in that zone', async () => {
  // 10:30 on March 2 in UTC is 00:30 on March 3 in Kiritimati.
  const definition = {
    oad: '0.2',
    id: 'com.example.today',
    version: '1.0.0',
    meta: { name: 'Today', description: 'The date it opened on.' },
    state: { opened: { type: 'date', initial: '=env.today' } },
  };
  const { MemoryRegistry } = await import('@openappdefinition/core');
  const place = { timeZone: 'Pacific/Kiritimati', locale: 'de-DE' };
  const host = new Host({ registry: new MemoryRegistry(), approver: { decide: async () => ({}) }, clock: new ManualClock('2026-03-02T10:30:00Z'), env: { timezone: place.timeZone, locale: place.locale } });
  const r = await host.load(definition, { principal: { id: 'p', kind: 'person', name: 'P', roles: [], onBehalfOf: null } });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  assert.equal(r.app.snapshot().state['opened'], '2026-03-03');
  await r.app.dispose();
});

/** The text of every call to `callee` in a source file, up to its closing parenthesis. */
function calls(source: string, callee: string): string[] {
  const out: string[] = [];
  for (let at = source.indexOf(callee); at !== -1; at = source.indexOf(callee, at + 1)) {
    let depth = 0;
    let end = at + callee.length - 1;
    for (; end < source.length; end++) {
      if (source[end] === '(') depth++;
      else if (source[end] === ')' && --depth === 0) break;
    }
    out.push(source.slice(at, end + 1));
  }
  return out;
}

test('a listed sample is given the samples\' locale, anything else the visitor\'s, and every run the visitor\'s zone', () => {
  const visitor = { timeZone: 'Asia/Tokyo', locale: 'de-DE' };
  assert.equal(SAMPLE_LOCALE, 'en-US');
  for (const name of SAMPLE_ORDER) assert.deepEqual(samplePlace(name, visitor), { timeZone: 'Asia/Tokyo', locale: SAMPLE_LOCALE }, name);
  assert.deepEqual(samplePlace(OWN, visitor), visitor, "a document of the visitor's own");
  assert.deepEqual(samplePlace('not-listed', visitor), visitor);
});

test('every host the playground and the gallery build gets its zone and locale from the one place, and so does every app they draw', () => {
  const sources: Record<string, RegExp> = {
    'playground/engine.ts': /const place = samplePlace\(o\.sample\.name, pagePlace\(\)\);/,
    'gallery/gallery.ts': /const place = \{ timeZone: pagePlace\(\)\.timeZone, locale: SAMPLE_LOCALE \};/,
  };
  for (const [file, decided] of Object.entries(sources)) {
    const source = readFileSync(join(pkg, file), 'utf8');
    assert.match(source, decided, `${file} reads the place once`);
    assert.doesNotMatch(source, /'en-US'|"en-US"/, `${file} names no locale of its own`);
    const hosts = calls(source, 'new Host(');
    assert.ok(hosts.length > 0, file);
    for (const h of hosts) assert.match(h, /env: \{ timezone: place\.timeZone, locale: place\.locale \}|\benv\b(?!:)/, `${file}: ${h.slice(0, 120)}`);
    const mounts = calls(source, 'mountLocalApp(');
    assert.ok(mounts.length > 0, file);
    for (const m of mounts) assert.match(m, /locale: place\.locale, timeZone: place\.timeZone/, `${file}: ${m.slice(0, 120)}`);
  }
  // The gallery's hosts take `env`, made from the same place.
  assert.match(readFileSync(join(pkg, 'gallery/gallery.ts'), 'utf8'), /const env = \{ timezone: place\.timeZone, locale: place\.locale \};/);
});
