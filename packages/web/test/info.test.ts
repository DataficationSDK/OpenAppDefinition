/**
 * App info's People, Activity and Developer parts: read a page at a time
 * through what the person's session gives, worded from what each record
 * holds (in full or in outline), with records that stand for several said
 * once, and the host's own view of the log kept apart.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { outline } from '@openappdefinition/grants';
import type { AuditRecord } from '@openappdefinition/grants';
import { activityLine, auditView, createShell, downloadWords, elements } from '../src/index.ts';
import type { ActivityPage, AppInfoSource, DownloadOffer, HostRoot, Shell } from '../src/index.ts';
import { ScriptedSession, node, settle, view } from './paint-helpers.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function open(info: AppInfoSource, developer = false): { w: Window; shell: Shell; root: HostRoot } {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { mode: 'light', app: { name: 'Support desk', icon: 'chat' }, activationDelayMs: 0, developer });
  shell.connect(new ScriptedSession(view(node('text', { value: 'x' }, { key: '1:/' }))), info, { inputDelayMs: 0, onRenderError: () => {} });
  return { w, shell, root: shell.root };
}

async function panel(t: { shell: Shell; root: HostRoot }, part: 'people' | 'activity' | 'developer'): Promise<HTMLElement> {
  t.shell.openInfo(part);
  await settle(16);
  const dialog = t.root.layer.querySelector('dialog') as HTMLElement;
  const found = dialog.querySelector(`[role="tabpanel"][data-part="${part}"]`) as HTMLElement | null;
  assert.ok(found !== null, `App info has ${part}`);
  return found;
}

const action = (id: string, at: string, name: string): ActivityPage['records'][number] => ({ id, at, app: null, kind: 'action', principal: { id: 'alice', kind: 'person' }, data: { action: name, phase: 'result' }, outcome: 'ok' });

test('Activity reads one page of the newest to draw, and one more, older, for each "Show earlier", with the cursor it was given', async () => {
  // Three pages, newest first, as App.audit({ order: 'newest' }) gives them; each cursor is opaque and handed back exactly.
  const pages = new Map<string | undefined, ActivityPage>();
  const at = (i: number): string => `2026-11-22T10:${String(i % 60).padStart(2, '0')}:00Z`;
  const page = (newest: number, count: number, next: string | null): ActivityPage => ({ records: Array.from({ length: count }, (_, i) => action(`r${newest - i}`, at(newest - i), `step${newest - i}`)), next });
  pages.set(undefined, page(229, 100, 'opaque:1'));
  pages.set('opaque:1', page(129, 100, '§ two'));
  pages.set('§ two', page(29, 30, null));
  const asked: (string | undefined)[] = [];
  const t = open({ you: 'alice', activity: (after) => (asked.push(after), pages.get(after) ?? { records: [], next: null, error: { code: 'action.invalidInput' } }) });
  const activity = await panel(t, 'activity');
  const lines = (): string[] => Array.from(activity.querySelectorAll('.oad-info-event')).map((x) => x.textContent ?? '');
  assert.deepEqual(asked, [undefined], 'one read to draw');
  assert.equal(lines().length, 100);
  assert.match(lines()[0] ?? '', /You ran step229$/, 'newest first');
  assert.match(lines()[99] ?? '', /You ran step130$/);
  const earlier = (): HTMLButtonElement | null => activity.querySelector('button[data-action="earlier"]');
  assert.equal(earlier()?.textContent, 'Show earlier');
  earlier()!.click();
  await settle(8);
  assert.deepEqual(asked, [undefined, 'opaque:1'], 'one more read, with the cursor exactly as it came');
  assert.equal(lines().length, 200);
  assert.match(lines()[199] ?? '', /You ran step30$/);
  earlier()!.click();
  await settle(8);
  assert.deepEqual(asked, [undefined, 'opaque:1', '§ two']);
  assert.equal(lines().length, 230);
  assert.match(lines()[229] ?? '', /You ran step0$/);
  assert.equal(earlier(), null, 'nothing earlier is left');
  assert.equal(asked.length, 3);
});

test('Activity says when earlier records could not be read, and shows nothing it was not given', async () => {
  let calls = 0;
  const t = open({
    activity: (after) => {
      calls++;
      if (after === undefined) return { records: [action('a', '2026-11-22T10:00:00Z', 'first')], next: 'c1' };
      return { records: [], next: null, error: { code: 'action.invalidInput', message: 'not a cursor' } };
    },
  });
  const activity = await panel(t, 'activity');
  assert.equal(activity.querySelectorAll('.oad-info-event').length, 1);
  assert.equal(calls, 1);
  const note = (): HTMLElement | undefined => Array.from(activity.querySelectorAll('p')).find((p) => p.textContent === 'Earlier activity could not be read.') as HTMLElement | undefined;
  assert.equal(note()?.hidden, true, 'nothing failed yet');
  (activity.querySelector('button[data-action="earlier"]') as HTMLButtonElement).click();
  await settle(8);
  assert.equal(calls, 2);
  assert.equal(activity.querySelectorAll('.oad-info-event').length, 1);
  assert.equal(note()?.hidden, false);
  assert.doesNotMatch(activity.textContent ?? '', /not a cursor/, 'the error’s own words are not shown');
  assert.equal(activity.querySelector('button[data-action="earlier"]'), null);
});

test('People: the owner reads how many have access; anyone else is not told a total', async () => {
  const owner = open({ you: 'pat', people: () => ({ people: [{ id: 'pat', name: 'Pat', owner: true }, { id: 'sam', name: 'Sam', owner: false }, { id: 'kim', name: 'Kim', owner: false }], next: null }) });
  const forOwner = await panel(owner, 'people');
  assert.match(forOwner.textContent ?? '', /^3 have access to this app\.Pat \(you\)OwnerSamMemberKimMember$/);
  const seen: (string | undefined)[] = [];
  const member = open({
    you: 'sam',
    people: (after) => {
      seen.push(after);
      return { people: [{ id: 'pat', name: 'Pat', owner: true }, { id: 'sam', name: '<b>Sam</b>\u202e', owner: false }], next: null };
    },
  });
  const forMember = await panel(member, 'people');
  assert.match(forMember.textContent ?? '', /^Only the owner sees everyone who has access\.Pat.*Owner<b>Sam<\/b> \(you\)Member$/);
  assert.equal(forMember.querySelector('b'), null, 'a name is text');
  assert.deepEqual(seen, [undefined]);
  // A page with more after it is followed with its cursor.
  const paged = open({ you: 'pat', people: (after) => (after === undefined ? { people: [{ id: 'pat', name: 'Pat', owner: true }], next: 'k1' } : { people: [{ id: 'lee', name: 'Lee', owner: false }], next: null }) });
  assert.match((await panel(paged, 'people')).textContent ?? '', /^2 have access/);
});

test('Developer: the host’s own view of the log says so', async () => {
  const t = open({ records: () => [{ id: 'x', at: '2026-11-22T10:00:00Z', app: null, kind: 'action', data: { action: 'go' }, outcome: 'ok' }] }, true);
  const dev = await panel(t, 'developer');
  assert.match(dev.querySelector('[data-note="host-view"]')?.textContent ?? '', /This computer’s own view of the log: every record, in full\. Nobody using the app reads it like this/);
});

test('activity lines: records that stand for several, cascades cut short, dropped events and discarded writes, in full and in outline', () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const e = elements(w.document as unknown as Document);
  const line = (r: unknown): string | null => activityLine(e, r as never, 'alice')?.textContent ?? null;
  const base = { app: null, at: '2026-11-22T10:00:00Z', outcome: 'ok' as const };
  // A record that stands for several says how many times and until when, once.
  assert.match(line({ ...base, id: '1', kind: 'action', principal: { id: 'alice', kind: 'person' }, data: { action: 'save', phase: 'result' }, count: 12, until: '2026-11-22T10:00:50Z' }) ?? '', /^You ran save, 12 times until \S/);
  assert.equal(line({ ...base, id: '1b', kind: 'action', principal: { id: 'alice', kind: 'person' }, data: { action: 'save', phase: 'result' }, count: 1 }), 'You ran save');
  // A rule or a read cut short because a chain of causes went too deep.
  const cascade = { ...base, outcome: 'error' as const, error: { code: 'rule.cascade', message: 'rule tidy would have run more than 16 levels below' } };
  assert.equal(line({ ...cascade, id: '2', kind: 'rule', principal: { id: 'alice', kind: 'person' }, data: { rule: 'tidy', part: [], depth: 17, phase: 'skipped' } }), 'The rule tidy did not run, because one change set off too many others');
  assert.equal(line({ ...cascade, id: '3', kind: 'rule', data: { source: 'rates', part: [], depth: 17, phase: 'skipped' } }), 'rates was not read, because one change set off too many others');
  assert.equal(line({ ...cascade, id: '4', outline: true, kind: 'rule', data: { part: [], depth: 17, phase: 'skipped' }, error: { code: 'rule.cascade' } }), 'Something the app would have done next did not run, because one change set off too many others');
  assert.equal(line({ ...base, id: '5', kind: 'rule', data: { rule: 'tidy', phase: 'fire' } }), null, 'a rule that ran is not a line of its own');
  // Events dropped because too many waited, with how many.
  const dropped = { ...base, outcome: 'error' as const, kind: 'event', count: 40, until: '2026-11-22T10:00:59Z' };
  assert.match(line({ ...dropped, id: '6', data: { capability: 'desk', event: 'changed', part: [], dropped: true }, error: { code: 'action.failed', message: 'more desk.changed events arrived' } }) ?? '', /^40 desk\.changed events were dropped, because too many were waiting, until .+$/);
  assert.match(line({ ...dropped, id: '7', outline: true, data: { capability: 'desk', event: 'changed', part: [], dropped: true }, error: { code: 'action.failed' } }) ?? '', /^40 desk\.changed events were dropped/);
  assert.equal(line({ ...dropped, id: '7b', outline: true, data: { capability: 'desk', event: 'changed', part: [] }, error: { code: 'action.failed' } }), null, 'a failed event that does not say it was dropped is not a drop');
  assert.equal(line({ ...dropped, id: '8', count: 1, data: { capability: 'desk', event: 'changed', part: [], dropped: true }, error: { code: 'action.failed', message: 'x' } }), 'An event desk.changed was dropped, because too many were waiting');
  assert.equal(line({ ...base, id: '9', kind: 'event', data: { capability: 'desk', event: 'changed' } }), null, 'an event delivered is not a line');
  // A write that could not be saved.
  const discarded = { ...base, outcome: 'error' as const, kind: 'state', error: { code: 'state.conflict', message: 'storage moved on' } };
  assert.equal(line({ ...discarded, id: '10', data: { discarded: true } }), 'A change could not be saved, so it was discarded');
  assert.equal(line({ ...discarded, id: '11', data: { discarded: true, offline: true }, count: 3, until: '2026-11-22T10:00:20Z' })?.startsWith('A change made while offline could not be saved, so it was discarded, 3 times until '), true);
  assert.equal(line({ ...discarded, id: '12', outline: true, data: { discarded: true }, error: { code: 'state.conflict' } }), 'A change could not be saved, so it was discarded');
  assert.equal(line({ ...discarded, id: '12b', outline: true, data: {}, error: { code: 'state.conflict' } }), null, 'a failed write that does not say it was discarded is not a discarded one');
  assert.equal(line({ ...discarded, id: '13', outline: true, data: { bind: 'title' }, error: { code: 'state.invalidValue' } }), null, 'a refused binding write is not a discarded one');
  // An outline does not say who acted, so neither does its line; nothing stands in for what it leaves out.
  assert.equal(line({ ...base, id: '14', outline: true, kind: 'action', data: { action: 'assignToMe', phase: 'result' } }), 'assignToMe was run');
  assert.equal(line({ ...base, id: '15', outline: true, kind: 'grant.issue', data: { request: 'readTickets' } }), 'readTickets was allowed');
  assert.equal(line({ ...base, id: '16', outline: true, kind: 'grant.revoke', data: { request: 'readTickets', declined: true } }), 'readTickets was turned off');
  // Identifiers with markup and direction characters stay identifiers.
  const hostile = activityLine(e, { ...cascade, id: '17', kind: 'rule', data: { rule: '<img src=x onerror=alert(1)>\u202eevil', phase: 'skipped' } } as never, 'alice') as HTMLElement;
  assert.equal(hostile.querySelector('img'), null);
  assert.equal(hostile.querySelector('code')?.textContent, '<img src=x onerror=alert(1)>evil');
});

test('an update says whether the app changed, which apps it includes changed, or both, and reads the same in full and in outline', () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const e = elements(w.document as unknown as Document);
  const A = 'sha256:' + 'a'.repeat(64);
  const B = 'sha256:' + 'b'.repeat(64);
  const part = (...path: string[]) => ({ part: path, fromId: `com.example.${path.at(-1)}`, fromVersion: '1.0.0', fromDigest: A, toId: `com.example.${path.at(-1)}`, toVersion: '1.0.0', toDigest: B });
  const record = (id: string, data: Record<string, unknown>): AuditRecord => ({ id, at: '2026-11-22T10:00:00Z', app: { id: 'com.example.trip', instance: 'i1' }, kind: 'update', outcome: 'ok', principal: { id: 'alice', kind: 'person' }, data: { check: 'definition', fromVersion: '1.0.0', fromDigest: A, ...data } });
  const cases: [AuditRecord, string][] = [
    // The app alone changed.
    [record('u1', { toVersion: '1.1.0', toDigest: B, parts: [], partsChanged: 0 }), 'The app was updated to version 1.1.0'],
    // Another app it includes, with the app the same and its version too.
    [record('u2', { toVersion: '1.0.0', toDigest: A, parts: [part('card')], partsChanged: 1 }), 'An app it includes changed: card'],
    [record('u3', { toVersion: '1.0.0', toDigest: A, parts: [part('card'), part('map'), part('savings')], partsChanged: 3 }), '3 apps it includes changed: card, map, savings'],
    // More than are named: the first few by name, a part of a part by its path, and how many more.
    [record('u4', { toVersion: '1.0.0', toDigest: A, parts: [part('card'), part('card', 'badge'), part('map'), part('savings'), part('weather')], partsChanged: 40 }), '40 apps it includes changed: card, card › badge, map and 37 more'],
    // Both: the version may be the same when the app changed, so its digest decides.
    [record('u5', { toVersion: '1.1.0', toDigest: B, parts: [part('card')], partsChanged: 1 }), 'The app was updated to version 1.1.0, and an app it includes changed: card'],
    [record('u6', { toVersion: '1.0.0', toDigest: B, parts: [part('card'), part('map')], partsChanged: 2 }), 'The app was updated to version 1.0.0, and 2 apps it includes changed: card, map'],
    // A record written before updates named their parts reads as it always did.
    [record('u7', { toVersion: '1.1.0', toDigest: B }), 'The app was updated to version 1.1.0'],
    [record('u8', { toVersion: '1.0.0', toDigest: A }), 'The app was updated to version 1.0.0'],
  ];
  for (const [r, expected] of cases) {
    assert.equal(activityLine(e, r, 'alice')?.textContent, expected, r.id);
    assert.equal(activityLine(e, outline(r), 'alice')?.textContent, expected, `${r.id} in outline`);
  }
  // Names come from the files, so they are shown as identifiers, as every name an app chose is.
  const hostile = activityLine(e, record('u9', { toVersion: '1.0.0', toDigest: A, parts: [part('<img src=x onerror=alert(1)>\u202eevil')], partsChanged: 1 }), 'alice') as HTMLElement;
  assert.equal(hostile.querySelector('img'), null);
  assert.deepEqual(Array.from(hostile.querySelectorAll('code')).map((c) => c.textContent), ['<img src=x onerror=alert(1)>evil']);
  assert.equal(hostile.querySelector('code')?.getAttribute('dir'), 'ltr');
  // Only a count, with no names an outline could keep: how many, and nothing stands in for the names.
  const unnamed = { ...record('u10', { toVersion: '1.0.0', toDigest: A, partsChanged: 2 }) };
  assert.equal(activityLine(e, unnamed, 'alice')?.textContent, '2 apps it includes changed');
  // A change of the declared requests, which the grant store records as an update, is not a line, as before.
  assert.equal(activityLine(e, { ...record('u11', {}), data: { check: 'declare', requests: ['readTickets'] } }, 'alice'), null);
});

test('a drop, a discarded write and a read cut short read the same in full and in outline, as the grant store outlines them', () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const e = elements(w.document as unknown as Document);
  const app = { id: 'com.example.desk', instance: 'i1' };
  const base = { app, at: '2026-11-22T10:00:00Z', outcome: 'error' as const };
  // As the runtime writes them, by someone else, so the reader of the outline is not who acted.
  const records: AuditRecord[] = [
    { ...base, id: 'd1', kind: 'event', principal: { id: 'com.example.desk', kind: 'app', onBehalfOf: { id: 'bob', kind: 'person' } }, data: { capability: 'desk', event: 'changed', part: [], dropped: true }, error: { code: 'action.failed', message: 'more desk.changed events arrived' }, count: 40, until: '2026-11-22T10:00:59Z' },
    { ...base, id: 'd2', kind: 'event', principal: { id: 'com.example.desk', kind: 'app' }, data: { capability: 'desk', event: 'changed', part: [], dropped: true }, error: { code: 'action.failed', message: 'x' }, count: 1 },
    { ...base, id: 's1', kind: 'state', principal: { id: 'bob', kind: 'person' }, data: { discarded: true }, error: { code: 'state.conflict', message: 'storage moved on' } },
    { ...base, id: 's2', kind: 'state', principal: { id: 'bob', kind: 'person' }, data: { discarded: true, offline: true }, error: { code: 'state.conflict', message: 'storage moved on' }, count: 3, until: '2026-11-22T10:00:20Z' },
    { ...base, id: 'r1', kind: 'rule', principal: { id: 'bob', kind: 'person' }, data: { source: 'rates', part: [], depth: 17, phase: 'skipped' }, error: { code: 'rule.cascade', message: 'state.rates would have been read more than 16 levels below' } },
    { ...base, id: 'r2', kind: 'rule', principal: { id: 'bob', kind: 'person' }, data: { rule: 'tidy', part: [], depth: 17, phase: 'skipped' }, error: { code: 'rule.cascade', message: 'rule tidy would have run more than 16 levels below' } },
  ];
  const expected = [
    /^40 desk\.changed events were dropped, because too many were waiting, until \S/,
    /^An event desk\.changed was dropped, because too many were waiting$/,
    /^A change could not be saved, so it was discarded$/,
    /^A change made while offline could not be saved, so it was discarded, 3 times until \S/,
    /^rates was not read, because one change set off too many others$/,
    /^The rule tidy did not run, because one change set off too many others$/,
  ];
  records.forEach((r, i) => {
    const full = activityLine(e, r, 'alice')?.textContent ?? null;
    const brief = activityLine(e, outline(r), 'alice')?.textContent ?? null;
    assert.match(full ?? '', expected[i]!, r.id);
    assert.equal(brief, full, r.id);
  });
  // The audit view shows what each outline holds, its member among it.
  const shown = auditView(records.slice(0, 5).map((r) => outline(r)), { document: w.document as unknown as Document });
  const details = Array.from(shown.querySelectorAll('.oad-entry details')).map((d) => d.textContent ?? '');
  assert.equal(details.length, 5);
  assert.match(details[0] ?? '', /droppedtrue/);
  assert.match(details[2] ?? '', /discardedtrue/);
  assert.match(details[3] ?? '', /offlinetrue/);
  assert.match(details[4] ?? '', /source“rates”/);
});

test('the audit view shows a record in outline as what an outline holds, with no stand-in for what it leaves out', () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const shown = auditView(
    [
      { id: 'o1', outline: true, at: '2026-11-22T10:00:00Z', app: null, kind: 'state', data: {}, outcome: 'error', error: { code: 'state.conflict' } },
      { id: 'o2', outline: true, at: '2026-11-22T10:01:00Z', app: null, kind: 'action', data: { action: 'assignToMe', phase: 'result' }, outcome: 'ok', count: 3, until: '2026-11-22T10:01:40Z' },
    ],
    { document: doc },
  );
  const entries = Array.from(shown.querySelectorAll('.oad-entry'));
  assert.equal(entries.length, 2);
  const first = entries[0]?.textContent ?? '';
  assert.match(first, /Given in outline: who acted, the values and the messages are not shown/);
  assert.doesNotMatch(first, /No principal recorded|undefined|none/);
  assert.match(first, /state\.conflict/);
  assert.equal(entries[0]?.querySelector('details'), null, 'an outline holding nothing has no details');
  assert.match(entries[1]?.querySelector('summary')?.textContent ?? '', /What the outline holds/);
  assert.match(entries[1]?.textContent ?? '', /3 times, the last /);
});

test('What it does offers "Download this app" where the host names a file, and a press asks the host to save it; anyone else is offered nothing', async () => {
  let saved = 0;
  const offered = open({ you: 'ana', downloadName: () => 'com.example.desk.oad.json', download: () => void saved++ });
  offered.shell.openInfo('what');
  await settle(16);
  const button = offered.root.layer.querySelector('button[data-action="download"]') as HTMLButtonElement | null;
  assert.equal(button?.textContent, 'Download this app');
  assert.match(offered.root.layer.querySelector('[data-part="download"]')?.textContent ?? '', /Saved as com\.example\.desk\.oad\.json\. The file holds the app, not what anyone entered in it\./);
  assert.equal(offered.root.layer.querySelector('[data-part="download"] [href]'), null, 'the panel holds no address');
  button!.click();
  assert.equal(saved, 1);
  const refusals: AppInfoSource[] = [
    { you: 'ben', downloadName: () => null, download: () => {} },
    { you: 'ben', download: () => {} },
    { you: 'ben', downloadName: () => 'a.oad.json' },
    { you: 'ben', downloadName: () => Promise.reject(new Error('refused')), download: () => {} },
    { you: 'ben', downloadName: () => '../a.oad.json', download: () => {} },
    { you: 'ben', downloadName: () => 'a.html', download: () => {} },
  ];
  for (const source of refusals) {
    const t = open(source);
    t.shell.openInfo('what');
    await settle(16);
    assert.equal(t.root.layer.querySelector('[data-part="download"]'), null);
    assert.doesNotMatch(t.root.layer.textContent ?? '', /Download this app/);
  }
});

test('the line under "Download this app" says, before the press, how many apps the file holds as the host counted them, or that it cannot hold them and why', async () => {
  // The words of the line, without the mark a warning has before them.
  const drawn = async (offer: unknown): Promise<Element | null> => {
    const t = open({ you: 'ana', downloadFile: () => offer as DownloadOffer, download: () => {} });
    t.shell.openInfo('what');
    await settle(16);
    return t.root.layer.querySelector('[data-part="download"] p');
  };
  const line = async (offer: unknown): Promise<string> => {
    const p = await drawn(offer);
    return (p?.querySelector(':scope > span:not(.oad-notice-mark)') ?? p)?.textContent ?? '';
  };
  const name = 'com.example.trip.oad.json';
  // Nothing included: the line of an app that includes nothing, to the letter.
  assert.equal(await line({ name, included: 0 }), 'Saved as com.example.trip.oad.json. The file holds the app, not what anyone entered in it.');
  assert.equal(await line({ name, included: 1 }), 'Saved as com.example.trip.oad.json. The file holds the app and the app it includes, not what anyone entered in it.');
  assert.equal(await line({ name, included: 2 }), 'Saved as com.example.trip.oad.json. The file holds the app and the 2 apps it includes, not what anyone entered in it.');
  assert.equal(
    await line({ name, included: 0, notCarried: 'the carried copies have 71 assets together, 7 more than the 64 in force, which every host accepts' }),
    'Saved as com.example.trip.oad.json. The file holds the app, not what anyone entered in it. It does not hold the apps it includes, so it will not open alone: the carried copies have 71 assets together, 7 more than the 64 in force, which every host accepts.',
  );
  // Design systems are said beside apps, in the phrases oad pack uses.
  assert.equal(await line({ name, included: 1, designs: 1 }), 'Saved as com.example.trip.oad.json. The file holds the app, the app it includes and 1 design system, not what anyone entered in it.');
  assert.equal(await line({ name, included: 0, designs: 1 }), 'Saved as com.example.trip.oad.json. The file holds the app and its design system, not what anyone entered in it.');
  // A catalog no file carries is named, also for an app that includes nothing; a file that will not open alone says that instead.
  assert.equal(
    await line({ name, included: 1, designs: 1, catalogs: ['com.example.finance'] }),
    'Saved as com.example.trip.oad.json. The file holds the app, the app it includes and 1 design system, not what anyone entered in it. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.',
  );
  assert.equal(
    await line({ name, included: 0, catalogs: ['com.example.finance', 7, null] }),
    'Saved as com.example.trip.oad.json. The file holds the app, not what anyone entered in it. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.',
  );
  assert.equal(
    await line({ name, included: 0, catalogs: ['com.example.finance'], notCarried: 'this computer has no app com.example.goalx that fits ^1.0.0' }),
    'Saved as com.example.trip.oad.json. The file holds the app, not what anyone entered in it. It does not hold the apps it includes, so it will not open alone: this computer has no app com.example.goalx that fits ^1.0.0.',
  );
  // The line is a quiet note when the file opens alone, and drawn as a warning when it will not.
  assert.equal((await drawn({ name, included: 1 }))?.className, 'oad-muted oad-small');
  const warning = await drawn({ name, included: 0, notCarried: 'this computer has no app com.example.goalx that fits ^1.0.0' });
  assert.equal(warning?.className, 'oad-notice oad-notice--warning oad-small');
  assert.equal(warning?.querySelector('.oad-notice-mark')?.getAttribute('aria-hidden'), 'true');
  // A count that is not a whole number above zero counts as none; a name that does not fit is no offer.
  for (const included of [-1, 1.5, '3', null]) assert.equal(await line({ name, included, designs: included }), 'Saved as com.example.trip.oad.json. The file holds the app, not what anyone entered in it.');
  assert.equal(await line({ name: '../trip.oad.json', included: 2 }), '');
  assert.equal(await line(null), '');
  // The words alone, as other pages may use them.
  assert.equal(downloadWords({ name: 'a.oad.json', included: 3 }), 'Saved as a.oad.json. The file holds the app and the 3 apps it includes, not what anyone entered in it.');
});
