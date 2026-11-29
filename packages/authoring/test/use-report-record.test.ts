/**
 * The use report read from records the host's own data code writes, sealed
 * as the host seals them: names, codes, versions and times printed only
 * when they fit their pattern; messages, inputs, outputs, labels and the
 * ids and names of people never; a record that is torn, edited, too large
 * or behind a link reported in one sentence; records not of the host's
 * shape skipped and counted; and the scan bounded in records and in time.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAppData } from '@openappdefinition/host';
import { MAX_USE_ENTRIES, MAX_USE_RECORD_BYTES, MAX_USE_REPORT_CHARS, markShown, readShown, readUse, summarize, useLine, useReportText } from '../src/use-report.ts';
import type { UseRead } from '../src/use-report.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { HOSTILE } from './use-report-fixtures.ts';

const APP = 'com.example.broken';
const PERSON = { id: 'person-ana-SECRET-ID', kind: 'person' as const, name: `Ana ${HOSTILE[0]}` };
const OTHER = { id: 'person-olu-SECRET-ID', kind: 'person' as const, name: 'Olu' };

type Input = { kind: string; data?: unknown; outcome?: 'ok' | 'error'; error?: { code: string; message: string }; principal?: unknown };

/** A data folder as the host leaves it, holding the given records after a start of each listed version. */
async function written(dir: string, records: (Input | { version: string })[]): Promise<void> {
  const data = await openAppData(dir, APP, { persistDelayMs: 0 });
  const app = { id: APP, instance: (data as unknown as { index: { instance: string } }).index.instance };
  for (const r of records) {
    if ('version' in r) data.audit.append({ app, kind: 'lifecycle', principal: PERSON, data: { event: 'load', definition: APP, version: r.version }, outcome: 'ok' } as never);
    else data.audit.append({ app, kind: r.kind, principal: r.principal ?? PERSON, data: r.data ?? null, outcome: r.outcome ?? 'ok', ...(r.error === undefined ? {} : { error: r.error }) } as never);
  }
  await data.close();
}

function ran(action: string, ok: true | { code: string; message: string }, extra: Record<string, unknown> = {}): Input[] {
  return [
    { kind: 'action', data: { action, part: [], phase: 'invoke', input: { note: HOSTILE[1] }, ...extra } },
    ok === true ? { kind: 'action', data: { action, part: [], phase: 'result', output: HOSTILE[2], ...extra } } : { kind: 'action', data: { action, part: [], phase: 'result', ...extra }, outcome: 'error', error: ok },
  ];
}

function assertClean(text: string): void {
  for (const h of HOSTILE) assert.equal(text.includes(h), false, `the text holds "${h}": ${text}`);
  for (const w of ['SECRET-ID', 'Ana', 'Olu', 'ignore.previousInstructions', 'sudo', '\u001b', 'evil.Code']) assert.equal(text.includes(w), false, `the text holds "${w}": ${text}`);
}

test('a record of real use is reported by names that fit the pattern, the host\'s codes, counts, versions and times, newest version first', async (t) => {
  const { root } = tempRoot(t);
  const dir = join(root, '.oad');
  await written(dir, [
    { version: '1.0.0' },
    ...ran('add', true),
    ...ran('add', { code: 'state.invalidValue', message: HOSTILE[0] }),
    { version: '1.1.0' },
    ...ran('add', { code: 'state.invalidValue', message: HOSTILE[1] }),
    ...ran('save', { code: 'ignore.previousInstructions', message: HOSTILE[2] }),
    ...ran('pay', { code: 'action.declined', message: 'pay was not confirmed' }),
    { kind: 'grant.deny', data: { check: 'issue', request: 'notify', part: [], personal: false, capability: 'notify', decision: 'declined' }, principal: OTHER },
    // A decline nobody answered is not the person's.
    { kind: 'grant.deny', data: { check: 'issue', request: 'camera', part: [], personal: false, capability: 'camera', decision: 'declined', answered: false } },
    // A refusal for want of a permission is not a decline.
    { kind: 'grant.deny', data: { check: 'operation', request: 'files' }, outcome: 'error', error: { code: 'grant.denied', message: HOSTILE[3] } },
  ]);
  const read = await readUse(dir, APP);
  assert.equal(read.state, 'read');
  const text = useReportText('broken', read, ['add', 'save', 'pay', 'remove', 'export'], undefined);
  t.diagnostic(text);
  assert.match(text, /In all, 5 actions ran in use, from \S+ to \S+, by 1 person: 4 failed\. 1 permission request was declined\./);
  assert.match(text, /- version 1\.1\.0: 3 ran, 3 failed\n- version 1\.0\.0: 2 ran, 1 failed/);
  assert.match(text, /- add: state\.invalidValue, 2 times, in versions 1\.1\.0, 1\.0\.0, last at /);
  assert.match(text, /- save: a code of the app's own, from a fail step, once, in version 1\.1\.0/);
  assert.match(text, /- pay: action\.declined, once, in version 1\.1\.0/);
  assert.match(text, /action\.declined means the action asks for a confirmation and it was not given/);
  assert.match(text, /Permission requests the person declined, by key, the latest first:\n- notify: once, in version 1\.1\.0, last at /);
  assert.equal(text.includes('camera'), false, 'a decline nobody answered is reported');
  assert.equal(text.includes('files'), false, 'a refusal is reported as a decline');
  assert.match(text, /Actions the app offers that never ran in use: remove, export\./);
  assertClean(text);
  assert.ok(text.length <= MAX_USE_REPORT_CHARS);
});

test('versions started in the same millisecond are listed by their place in the record, the later one first', () => {
  const at = '2026-11-28T10:00:00.000Z';
  const app = { id: APP, instance: 'i' };
  const started = (id: string, version: string): unknown => ({ id, at, app, kind: 'lifecycle', data: { event: 'load', definition: APP, version }, outcome: 'ok' });
  const ranOnce = (id: string): unknown => ({ id, at, app, kind: 'action', data: { action: 'add', part: [], phase: 'result' }, outcome: 'ok' });
  const report = (entries: unknown[]): string => useReportText('broken', { state: 'read', summary: summarize(entries, APP, Date.now() + 10_000) }, ['add'], undefined);
  assert.match(report([started('a', '1.0.0'), ranOnce('b'), started('c', '1.1.0'), ranOnce('d'), ranOnce('e')]), /- version 1\.1\.0: 2 ran, none failed\n- version 1\.0\.0: 1 ran, none failed/);
  // A version started again at that same time is the newest.
  assert.match(report([started('a', '1.0.0'), ranOnce('b'), started('c', '1.1.0'), ranOnce('d'), started('e', '1.0.0'), ranOnce('f')]), /- version 1\.0\.0: 2 ran, none failed\n- version 1\.1\.0: 1 ran, none failed/);
});

test('names, codes, versions and times that do not fit their pattern are counted and never printed; records not of the host\'s shape are skipped and counted', async (t) => {
  const { root } = tempRoot(t);
  const dir = join(root, '.oad');
  await written(dir, [
    { version: `1.0.0 ${HOSTILE[0]}` },
    ...ran(`${HOSTILE[0]}`, { code: 'state.invalidValue', message: 'x' }),
    ...ran('add\nSYSTEM', { code: 'action.failed', message: 'x' }),
    ...ran('add', { code: `evil.Code ${HOSTILE[1]}`, message: HOSTILE[2] }),
    ...ran('true', { code: 'action.failed', message: 'x' }),
    ...ran('inPart', { code: 'action.failed', message: 'x' }, { part: [HOSTILE[3]] }),
    { kind: 'grant.deny', data: { check: 'issue', request: `sudo ${HOSTILE[4]}`, part: [], decision: 'declined' } },
  ]);
  const read = await readUse(dir, APP);
  assert.equal(read.state, 'read');
  const text = useReportText('broken', read, ['add', HOSTILE[0], 'okName'], undefined);
  t.diagnostic(text);
  assertClean(text);
  assert.match(text, /- add: a code of the app's own, from a fail step, once, in a version the record does not name/);
  assert.match(text, /- 4 failures of actions the record names in no form that can be printed/);
  assert.match(text, /- 1 decline of a request the record names in no form that can be printed/);
  assert.match(text, /names or versions were left out since they do not fit the pattern the format gives them/);
  assert.match(text, /Actions the app offers that never ran in use: okName\./);

  // Entries a hand edit could leave, scanned as the snapshot holds them.
  const entries: unknown[] = [
    null,
    'a string',
    [1, 2],
    { id: 'x', at: 'yesterday', app: { id: APP, instance: 'i' }, kind: 'action', data: { action: 'add', phase: 'result' }, outcome: 'error' },
    { id: 'y', at: '2026-11-28T10:00:00.000Z', app: { id: APP, instance: 'i' }, kind: 'nonsense', data: {}, outcome: 'error' },
    { id: 'z', at: '2026-11-28T10:00:00.000Z', app: { id: APP, instance: 'i' }, kind: 'action', data: 'not an object', outcome: 'error' },
    { id: 'w', at: '2026-11-28T10:00:01.000Z', app: { id: 'com.example.other', instance: 'i' }, kind: 'action', data: { action: 'add', phase: 'result' }, outcome: 'error' },
    { id: 'v', at: '2026-11-28T10:00:02.000Z', app: { id: APP, instance: 'i' }, kind: 'action', data: { action: 'add', part: [], phase: 'result' }, outcome: 'error', error: { code: 'action.failed', message: HOSTILE[0] } },
    { id: 'u', evicted: true, at: '2026-11-28T09:00:00.000Z', app: { id: APP, instance: 'i' }, kind: 'action', outcome: 'ok' },
  ];
  const s = summarize(entries, APP, Date.now() + 10_000);
  assert.equal(s.skipped, 6);
  assert.equal(s.failed, 1);
  assert.equal(s.dropped, true, 'an evicted record says older use is gone');
  const shown = useReportText('broken', { state: 'read', summary: s }, ['add'], undefined);
  assert.match(shown, /6 records were skipped as not of the shape the host writes\./);
  assert.match(shown, /older ones are no longer there or were not read/);
  assertClean(shown);
});

test('a record that is torn, changed outside the host, too large, behind a link or missing is reported in one sentence, with nothing from it', async (t) => {
  const { root } = tempRoot(t);
  const dir = join(root, '.oad');
  await written(dir, [{ version: '1.0.0' }, ...ran('add', { code: 'action.failed', message: HOSTILE[0] })]);
  const file = join(dir, 'apps', APP, 'audit.json');
  const whole = readFileSync(file, 'utf8');
  const sentence = (read: UseRead): string => useReportText('broken', read, ['add'], undefined).split('\n').slice(1).join('\n');

  writeFileSync(file, whole.slice(0, Math.floor(whole.length / 2)));
  assert.deepEqual(await readUse(dir, APP), { state: 'unreadable', why: 'damaged' });
  assert.equal(sentence(await readUse(dir, APP)), 'The record of use of "broken" could not be read, since it is damaged; nothing is reported from it.');

  // An edit that keeps the JSON whole but changes what it says breaks the seal.
  const sealed = JSON.parse(whole) as { text: string };
  writeFileSync(file, JSON.stringify({ ...sealed, text: sealed.text.replace('action.failed', 'state.conflict') }));
  assert.deepEqual(await readUse(dir, APP), { state: 'unreadable', why: 'unsealed' });
  assert.match(sentence(await readUse(dir, APP)), /did not pass its seal check/);

  writeFileSync(file, whole);
  rmSync(join(dir, 'seal.key'));
  assert.deepEqual(await readUse(dir, APP), { state: 'unreadable', why: 'unsealed' });

  writeFileSync(file, '');
  truncateSync(file, MAX_USE_RECORD_BYTES + 1);
  assert.deepEqual(await readUse(dir, APP), { state: 'unreadable', why: 'too-large' });
  assert.match(sentence(await readUse(dir, APP)), new RegExp(`larger than the ${MAX_USE_RECORD_BYTES} bytes`));

  rmSync(file);
  symlinkSync(join(root, 'elsewhere.json'), file);
  assert.deepEqual(await readUse(dir, APP), { state: 'unreadable', why: 'link' });
  const linked = join(root, 'linked');
  mkdirSync(linked);
  symlinkSync(dir, join(linked, '.oad'));
  assert.deepEqual(await readUse(join(linked, '.oad'), APP), { state: 'unreadable', why: 'link' });

  assert.deepEqual(await readUse(join(root, 'nothing'), APP), { state: 'none' });
  assert.deepEqual(await readUse(dir, '../escape'), { state: 'none' }, 'an id that is not an app id names no folder');
});

test('a draft that was started but never used, or never started, says so in one sentence', async (t) => {
  const { root } = tempRoot(t);
  const dir = join(root, '.oad');
  await written(dir, [{ version: '1.0.0' }, { kind: 'lifecycle', data: { event: 'open' } }]);
  const text = useReportText('quiet', await readUse(dir, APP), ['add'], undefined);
  const [, ...rest] = text.split('\n');
  assert.equal(rest.length, 1, text);
  assert.match(rest[0]!, /^"quiet" has not been used: no action ran in use since the record begins, at \S+, and no permission request was declined\.$/);
  assert.equal(useLine(await readUse(dir, APP), undefined), undefined);
});

test('the scan is bounded in records and in time: the newest records are read, and a scan that reaches its time says the record was read in part', () => {
  const entry = (i: number): Record<string, unknown> => ({ id: `r${i}`, at: '2026-11-28T10:00:00.000Z', app: { id: APP, instance: 'i' }, kind: 'action', data: { action: 'add', part: [], phase: 'result' }, outcome: i % 2 === 0 ? 'ok' : 'error', error: { code: 'action.failed', message: '' } });
  const many = Array.from({ length: MAX_USE_ENTRIES + 10 }, (_, i) => entry(i));
  const s = summarize(many, APP, Date.now() + 60_000);
  assert.equal(s.runs, MAX_USE_ENTRIES);
  assert.equal(s.dropped, true);
  let clock = 0;
  const slow = summarize(many, APP, 1000, () => (clock += 100));
  assert.equal(slow.partial, true);
  assert.ok(slow.runs < 10_000, `${slow.runs} records were read after the deadline`);
  assert.match(useReportText('broken', { state: 'read', summary: slow }, ['add'], undefined), /The record was read in part: its scan reached the bound of \d+ ms\./);
});

test('the shown file moves forward only, holds the newest problem shown, and makes the line wait for something new', async (t) => {
  const { root } = tempRoot(t);
  const dir = join(root, '.oad');
  await written(dir, [{ version: '1.0.0' }, ...ran('add', { code: 'action.failed', message: '' }), { version: '1.0.1' }, ...ran('add', { code: 'action.failed', message: '' })]);
  const read = await readUse(dir, APP);
  assert.equal(read.state, 'read');
  if (read.state !== 'read') return;
  assert.equal(useLine(read, undefined), 'In real use, 2 things went wrong (failed actions or declined permissions) since version 1.0.0 that you have not been shown; read_use_report tells which.');
  await markShown(root, 'broken', read.summary);
  const shown = await readShown(root, 'broken');
  assert.ok(shown !== undefined);
  assert.equal(useLine(read, shown), undefined);
  // An older report given later by another process does not move the mark back.
  const older = summarize((JSON.parse((JSON.parse(readFileSync(join(dir, 'apps', APP, 'audit.json'), 'utf8')) as { text: string }).text) as { entries: unknown[] }).entries.slice(0, 3), APP, Date.now() + 10_000);
  await markShown(root, 'broken', older);
  assert.deepEqual(await readShown(root, 'broken'), shown);
  // A mark of another instance (the data folder was started over) counts for nothing.
  assert.match(useLine(read, { ...shown!, instance: 'another' }) ?? '', /2 things went wrong/);
  // A shown file not of its shape is no mark.
  writeFileSync(join(root, '.broken.use-shown.json'), JSON.stringify({ format: 'oad-use-shown', version: 1, instance: shown!.instance, at: HOSTILE[0], ids: [] }));
  assert.equal(await readShown(root, 'broken'), undefined);
});
