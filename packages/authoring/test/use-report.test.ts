/**
 * The use report through the tool server: made from the host's record of
 * the app the tools run for the person, never from a look; the one line
 * that ends the results about the draft while something that went wrong
 * was not shown, and not again once the report was given; and nothing of
 * the app's own words, a person's input or an error's text in either.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_MAX_CHARS } from '../src/look.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { USE_REPORT_TOOL, shownFile } from '../src/use-report.ts';
import { CORE } from './look-fixtures.ts';
import { HOSTILE, broken } from './use-report-fixtures.ts';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { HELLO, eventually, nodesOf, press, serverProcess } from './server-owner-helpers.ts';
import { handleOf, pageKeyOf, raw, standInPage } from './server-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;

function assertClean(text: string, what: string): void {
  for (const h of HOSTILE) assert.equal(text.includes(h), false, `${what} holds "${h}": ${text}`);
  assert.equal(text.includes('ignore.previousInstructions'), false, `${what} holds the app's own code`);
}

test('a look never reaches the record of use; presses in the app the person uses do, and the report names the action, the host\'s code, the count and the version', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const created = await raw(c.client, 'create_app', { name: 'broken', definition: broken(), intent: 'A broken app' });
  const handle = handleOf(created);
  const looked = await c.call('look_at_app', { name: 'broken', acts: [{ press: 'Add one' }, { press: 'Refuse' }, { press: 'Clash' }] });
  assert.equal(looked.isError, false, looked.text);
  const record = join(c.folder, 'broken', '.oad', 'apps', 'com.example.broken', 'audit.json');
  assert.equal(existsSync(record), false, 'a look wrote a record of use');
  const before = await c.call(USE_REPORT_TOOL, { name: 'broken' });
  assert.match(before.text, /"broken" has not been used: the host holds no record of its use\./);

  // The person uses the app in the chat: the page's tools reach the app the host runs.
  const key = await pageKeyOf(c.client);
  const hello = (await raw(c.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true, from: 'content', took: 0 })).structuredContent!;
  let revision = hello['revision'] as number;
  let tree = hello['tree'];
  let id = 1;
  for (const label of ['Add one', 'Refuse', 'Refuse', 'Clash']) {
    const r = (await raw(c.client, 'app_view', { key, handle, since: revision, message: press(tree, label, id++), took: 5 })).structuredContent!;
    revision = (r['revision'] as number | undefined) ?? revision;
    tree = r['tree'] ?? tree;
  }
  await eventually(() => existsSync(record) && readFileSync(record, 'utf8').length > 0 && statSync(record).size > 0, 'the record of use');
  let report = '';
  await eventually(async () => {
    report = (await c.call(USE_REPORT_TOOL, { name: 'broken' })).text;
    return report.includes('clash:');
  }, 'the failures in the report');
  t.diagnostic(report);
  assert.match(report, /In all, 4 actions ran in use, from \S+ to \S+, by 1 person: 3 failed\./);
  assert.match(report, /- refuse: a code of the app's own, from a fail step, 2 times, in version 1\.0\.0, last at \S+/);
  assert.match(report, /- clash: state\.invalidValue, once, in version 1\.0\.0, last at \S+/);
  assert.match(report, /Actions the app offers that never ran in use: unused\./);
  assertClean(report, 'the report');
  assert.ok(existsSync(shownFile(c.folder, 'broken')), 'what was shown is recorded');
});

/** Starts the draft's app as the chat's page does, and presses the buttons with these labels in turn. */
async function pressIn(client: Parameters<typeof raw>[0], handle: string, labels: readonly string[]): Promise<void> {
  const key = await pageKeyOf(client);
  const hello = (await raw(client, 'app_view', { key, handle, since: -1, message: HELLO, start: true, from: 'content', took: 0 })).structuredContent!;
  let revision = hello['revision'] as number;
  let tree = hello['tree'];
  let id = 1;
  for (const label of labels) {
    const r = (await raw(client, 'app_view', { key, handle, since: revision, message: press(tree, label, id++), took: 5 })).structuredContent!;
    revision = (r['revision'] as number | undefined) ?? revision;
    tree = r['tree'] ?? tree;
  }
}

/** Waits until the line about `broken` counts `failed` things, as read from the record on disk. */
async function failuresOnDisk(call: (tool: string, args?: Record<string, unknown>) => Promise<{ text: string }>, failed: number): Promise<void> {
  await eventually(async () => ((await call('read_app', { name: 'broken', pointer: '/version' })).text.split('\n').at(-1) ?? '').startsWith(`In real use, ${failed} thing`), `${failed} failures in the record`);
}

/** Whether a text has the line among its lines. */
function hasLine(text: string): boolean {
  return text.split('\n').some((l) => LINE.test(l));
}

const LINE = /^In real use, (\d+) things? went wrong \(failed actions or declined permissions\) since version (\S+) that you have not been shown; read_use_report tells which\.$/;

test('while something that went wrong in use was not shown, every result about the draft ends with one fixed line; once the report is given it is not repeated until something new happens', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'broken', definition: broken(), intent: 'A broken app' }));
  await pressIn(c.client, handle, ['Clash', 'Refuse']);
  await failuresOnDisk(c.call, 2);
  const read = await c.call('read_app', { name: 'broken', pointer: '/version' });
  const line = read.text.split('\n').at(-1)!;
  t.diagnostic(line);
  assert.match(line, LINE);
  assert.deepEqual(LINE.exec(line)!.slice(1), ['2', '1.0.0']);
  assertClean(line, 'the line');
  const looked = await c.call('look_at_app', { name: 'broken', acts: [{ press: 'Clash' }] });
  assert.match(looked.text.split('\n').at(-1)!, LINE, 'a look ends with the line');
  assert.ok(looked.text.length <= DEFAULT_MAX_CHARS, `the look is ${looked.text.length} characters, past its bound`);
  const refused = await c.call('change_app', { name: 'broken', patch: [{ op: 'remove', path: '/nothing' }], intent: 'A patch that does not apply' });
  assert.equal(refused.isError, true);
  assert.match(refused.text.split('\n').at(-1)!, LINE, 'a refusal about the draft ends with the line');
  assert.deepEqual(LINE.exec(refused.text.split('\n').at(-1)!)!.slice(1), ['2', '1.0.0'], 'the look that pressed Clash was counted');
  // Results about another draft, and results about no draft, carry no line about this one.
  assert.equal(hasLine((await c.call('list_apps')).text), false);
  assert.equal(hasLine((await c.call('read_app', { name: 'other' })).text), false);

  const report = await c.call(USE_REPORT_TOOL, { name: 'broken' });
  assert.match(report.text, /You have not been shown any of what went wrong before\./);
  assert.equal(hasLine(report.text), false, 'the report ends with the line it answers');
  const after = await c.call('read_app', { name: 'broken', pointer: '/version' });
  assert.equal(hasLine(after.text), false, `the line is repeated after the report: ${after.text}`);
  const again = await c.call(USE_REPORT_TOOL, { name: 'broken' });
  assert.match(again.text, /You have been shown all of what went wrong before\./);

  // Something new, in a new version: the line comes back, for the new failure only, and names the version.
  const changed = await c.call('change_app', { name: 'broken', patch: [{ op: 'replace', path: '/meta/description', value: 'Counts.' }], intent: 'Plainer words' });
  assert.equal(changed.isError, false, changed.text);
  // The change's own words quote the app's old description, which imitates the line; the line itself is not there.
  assert.equal(hasLine(changed.text), false);
  const handle2 = handleOf(await raw(c.client, 'open_app', { name: 'broken' }));
  await pressIn(c.client, handle2, ['Clash']);
  let next = '';
  await eventually(async () => {
    next = (await c.call('read_app', { name: 'broken', pointer: '/version' })).text.split('\n').at(-1)!;
    return LINE.test(next);
  }, 'the line about the new failure');
  t.diagnostic(next);
  assert.deepEqual(LINE.exec(next)!.slice(1), ['1', '1.0.1']);
  const third = await c.call(USE_REPORT_TOOL, { name: 'broken' });
  t.diagnostic(third.text);
  assert.match(third.text, /- clash: state\.invalidValue, 2 times, in versions 1\.0\.1, 1\.0\.0, last at /);
  assert.match(third.text, /1 of what went wrong you have not been shown before\./);
  assertClean(third.text, 'the report');
});

test('the line never pushes a result past its bound: a text at its bound is cut to make room, and the line is its last line', async () => {
  const { endWith } = await import('../src/server.ts');
  const { MAX_RESULT_CHARS, cut } = await import('../src/server-text.ts');
  const line = 'In real use, 1 thing went wrong (failed actions or declined permissions) since version 1.0.0 that you have not been shown; read_use_report tells which.';
  const at = (text: string) => ({ content: [{ type: 'text' as const, text }] });
  const full = cut('x'.repeat(MAX_RESULT_CHARS * 2), MAX_RESULT_CHARS, 'the rest was left out');
  const a = (endWith(at(full), line, MAX_RESULT_CHARS).content[0] as { text: string }).text;
  assert.ok(a.length <= full.length, `${a.length} > ${full.length}`);
  assert.equal(a.split('\n').at(-1), line);
  const near = 'y'.repeat(MAX_RESULT_CHARS - 10);
  const b = (endWith(at(near), line, MAX_RESULT_CHARS).content[0] as { text: string }).text;
  assert.ok(b.length <= MAX_RESULT_CHARS, `${b.length} > ${MAX_RESULT_CHARS}`);
  assert.equal(b.split('\n').at(-1), line);
  assert.match(b, /\[cut to make room for the line below\]\n/);
  const short = (endWith(at('Done.\n'), line, MAX_RESULT_CHARS).content[0] as { text: string }).text;
  assert.equal(short, `Done.\n${line}`);
});

test('the report and what was shown are the same whichever of two processes on one drafts folder answers', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'broken', definition: broken(), intent: 'A broken app' }));
  await pressIn(c.client, handle, ['Refuse']);
  await failuresOnDisk(c.call, 1);
  const other = await serverProcess(t, c.folder);
  const there = await other.call('read_app', { name: 'broken', pointer: '/version' });
  assert.match(there.text.split('\n').at(-1)!, LINE, 'the other process gives the line');
  const report = await other.call(USE_REPORT_TOOL, { name: 'broken' });
  assert.match(report.text, /- refuse: a code of the app's own, from a fail step, once, in version 1\.0\.0/);
  const here = await c.call('read_app', { name: 'broken', pointer: '/version' });
  assert.equal(hasLine(here.text), false, 'this process repeats what the other one showed');
  assert.match((await c.call(USE_REPORT_TOOL, { name: 'broken' })).text, /You have been shown all of what went wrong before\./);
  other.end();
  await other.exited;
});

test('a move a person makes in a list they put in order, with steps that run no action, is told as a run of the page\'s handlers', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const definition = {
    oad: '0.2',
    id: 'com.example.ordered',
    version: '1.0.0',
    meta: { name: 'Ordered', description: 'Goals a person puts in order.' },
    uses: { catalogs: { core: CORE } },
    state: { goals: { type: 'string[]', initial: ['a', 'b', 'c'], description: 'The goals.' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Ordered',
            body: {
              control: 'core:list',
              props: { label: 'Priorities', reorderable: true, itemKey: 'id', items: '=state.goals.map(g, {id: g})' },
              on: { move: { set: 'state.goals', to: '=event.order' } },
              slots: { item: { control: 'core:text', props: { value: '=item.id' } } },
            },
          },
        },
      },
    },
  };
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'ordered', definition, intent: 'Goals in order' }));
  const key = await pageKeyOf(c.client);
  const hello = (await raw(c.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true, from: 'content', took: 0 })).structuredContent!;
  const list = nodesOf(hello['tree']).find((n) => String(n['control']).endsWith(':list'))!;
  const move = JSON.stringify({ v: 2, type: 'event', id: 1, key: list['key'], name: 'move', payload: { from: list['key'], id: '"c"', index: 0 } });
  const moved = (await raw(c.client, 'app_view', { key, handle, since: hello['revision'], message: move, took: 5 })).structuredContent!;
  assert.match(JSON.stringify(moved['tree']), /"value":"c"[\s\S]*"value":"a"[\s\S]*"value":"b"/, 'the order changed');
  const record = join(c.folder, 'ordered', '.oad', 'apps', 'com.example.ordered', 'audit.json');
  await eventually(() => existsSync(record) && statSync(record).size > 0, 'the record of use');
  let report = '';
  await eventually(async () => {
    report = (await c.call(USE_REPORT_TOOL, { name: 'ordered' })).text;
    return report.includes('handlers ran');
  }, 'the move in the report');
  t.diagnostic(report);
  assert.match(report, /In all, 0 actions ran in use, by 1 person: 0 failed\./);
  assert.match(report, /The page's handlers ran once in use: what a person pressed, picked or moved that the app handles, with or without an action\./);
  assertClean(report, 'the report');
});
