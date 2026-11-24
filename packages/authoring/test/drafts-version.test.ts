/**
 * The versions the tools give: above every version a history holds, so none
 * is used twice, and a new major version when a change removes what other
 * apps or agents may rely on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, highestVersion, raiseMajor } from '../src/drafts.ts';
import type { ChangeResult } from '../src/drafts.ts';
import { ADD_PERMISSION, AGENT, counter, readDefinition, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';
import { connected } from './server-helpers.ts';

function changed(r: { ok: boolean }): ChangeResult {
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 500));
  return r as ChangeResult;
}

/** A counter with a second action that nothing in it uses. */
function withReset(): Record<string, unknown> {
  return counter({ actions: { add: { description: 'Count one more.', steps: [{ set: 'state.count', to: '=state.count + 1' }] }, reset: { description: 'Start again.', steps: [{ set: 'state.count', to: 0 }] } } });
}

test('versions are compared as the standard orders them', () => {
  assert.ok(compareVersions('1.0.10', '1.0.9')! > 0);
  assert.ok(compareVersions('2.0.0-beta.2', '2.0.0-beta.10')! < 0);
  assert.ok(compareVersions('2.0.0-beta', '2.0.0')! < 0);
  assert.equal(compareVersions('1.0', '1.0.0'), undefined);
  assert.equal(highestVersion('1.0.1', ['1.0.0', '1.0.2', '1.0.1', 'draft']), '1.0.2');
  assert.equal(highestVersion('draft-3', ['9.0.0']), 'draft-3');
  assert.equal(raiseMajor('1.4.2'), '2.0.0');
  assert.equal(raiseMajor('one'), undefined);
});

test('after a reversal recorded as a change of its own, the next version is above every version the history holds', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  const withPermission = counter({ capabilities: (ADD_PERMISSION[0]!.value as Record<string, unknown>), grants: (ADD_PERMISSION[1]!.value as Record<string, unknown>) });
  assert.ok((await drafts.createDraft({ name: 'counter', definition: withPermission, intent: 'make', by: AGENT })).ok);
  // Taking the permission away narrows the app; taking that back widens it, so the reversal is recorded, at the version before.
  assert.equal(changed(await drafts.changeDraft({ name: 'counter', patch: [{ op: 'remove', path: '/grants' }, { op: 'remove', path: '/capabilities' }], intent: 'no weather', by: AGENT })).version, '1.0.1');
  const undone = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.ok(undone.ok && undone.recorded && undone.version === '1.0.0', JSON.stringify(undone).slice(0, 300));
  const later = changed(await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: 'Later.' }], intent: 'later', by: AGENT }));
  assert.equal(later.version, '1.0.2');
  assert.equal(later.versionRaised, true);
  const versions = readHistoryFile(folder, 'counter').entries.map((e) => e.version);
  assert.deepEqual(versions, ['1.0.0', '1.0.1', '1.0.0', '1.0.2']);
});

test('a change that removes an action, with the version left as it was, gets a new major version and says why', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: withReset(), intent: 'make', by: AGENT })).ok);
  const r = changed(await drafts.changeDraft({ name: 'counter', patch: [{ op: 'remove', path: '/actions/reset' }], intent: 'no reset', by: AGENT }));
  assert.equal(r.version, '2.0.0');
  assert.equal(r.majorRaised, true);
  assert.equal(r.breaking, undefined);
  assert.equal(readDefinition(folder, 'counter')['version'], '2.0.0');
  assert.deepEqual(readHistoryFile(folder, 'counter').entries.map((e) => e.version), ['1.0.0', '2.0.0']);
  assert.match(r.explanation ?? '', /reset/);
  assert.doesNotMatch(r.explanation ?? '', /major version did not go up|The version changes from/);
  // An ordinary change after it raises the last number again.
  assert.equal(changed(await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: 'x' }], intent: 'x', by: AGENT })).version, '2.0.1');
});

test('through the tools: a new major version is said, and a version the patch set that is not one is named with the patch that fixes it', async (t) => {
  const c = await connected(t);
  assert.equal((await c.call('create_app', { name: 'counter', definition: withReset(), intent: 'make' })).isError, false);
  const raised = await c.call('change_app', { name: 'counter', patch: [{ op: 'remove', path: '/actions/reset' }], intent: 'no reset' });
  assert.match(raised.text, /^Changed "counter" to version 2\.0\.0, a new major version raised by itself from 1\.0\.0: the change removes or renames something other apps or agents may rely on \(an action, an input of an action, an export or a value agents can read\), and the standard asks for a new major version when a change does\.\n/);

  const back = await c.call('change_app', { name: 'counter', patch: [{ op: 'add', path: '/actions/reset', value: { description: 'Start again.', steps: [{ set: 'state.count', to: 0 }] } }], intent: 'reset again' });
  assert.match(back.text, /^Changed "counter" to version 2\.0\.1, raised by itself from 2\.0\.0 since the patch left the version as it was\.\n/);
  const set = await c.call('change_app', { name: 'counter', patch: [{ op: 'remove', path: '/actions/reset' }, { op: 'replace', path: '/version', value: '2.0.5' }], intent: 'no reset, my version' });
  assert.match(set.text, /^Changed "counter" to version 2\.0\.5\.\nThe change removes or renames something other apps or agents may rely on .*, but version 2\.0\.5 does not raise the major number of 2\.0\.1\. Raise it with change_app: \{ "op": "replace", "path": "\/version", "value": "3\.0\.0" \}\.\n/);
});
