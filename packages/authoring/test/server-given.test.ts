/**
 * What a result says the person will be asked to allow: each request with
 * when it is asked, or that a host gives it without asking, with the host's
 * reason. An app whose only request is a code module asks for nothing; one
 * with a code module and a request that is asked lists both, each as it is;
 * an optional request is asked when something first needs it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE } from './look-fixtures.ts';
import { DRAWS_SCREENS, connected, connectedWith } from './server-helpers.ts';

/** A module that adds one to a number, as a code module of an app. */
const ADD_ONE = { description: 'Adds one.', runtime: 'js', input: { n: { type: 'integer' } }, output: 'integer', source: 'export default function ({ n }) { return n + 1; }' };

/** An app with the code module `addOne` under the request `math`, and the requests `extra` besides. */
function app(extra: Record<string, unknown>, withCode = true): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.given',
    version: '1.0.0',
    meta: { name: 'Given', description: 'Counts with a module.' },
    uses: { catalogs: { core: CORE } },
    ...(Object.keys(extra).length === 0 ? {} : { capabilities: { notify: { contract: 'core:notify', description: 'Tells you things.' } } }),
    grants: { ...(withCode ? { math: { code: 'addOne', reason: 'Adds one, inside the app.' } } : {}), ...extra },
    ...(withCode ? { code: { addOne: ADD_ONE } } : {}),
    state: { n: { type: 'integer', initial: 0, description: 'The count.' } },
    actions: { add: { description: 'Add one.', steps: withCode ? [{ code: 'addOne', with: { n: '=state.n' }, as: 'r' }, { set: 'state.n', to: '=r' }] : [{ set: 'state.n', to: '=state.n + 1' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Given', body: { control: 'core:button', props: { label: 'Add' }, on: { press: { run: 'add' } } } } } } },
  };
}

/** Notifications to the person and to others: telling others reaches outside the app, so the person is asked. */
const NOTIFY_REQUIRED = { tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you and others when the count changes.' } };
const NOTIFY_OPTIONAL = { tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you and others when the count changes.', required: false } };
/** Notifications shown only inside the app: the host gives them without asking. */
const NOTIFY_SELF = { tellMe: { capability: 'notify', scopes: ['notify.self'], reason: 'Tells you when the count changes.', required: false } };

/** The lines about permissions of a result: from its first line that names them to the empty line after them. */
function permissionLines(text: string): string[] {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^(What the person will be asked to allow|The app asks)/.test(l));
  assert.ok(at >= 0, text);
  const end = lines.indexOf('', at);
  return lines.slice(at, end < 0 ? undefined : end);
}

test('an app whose only request is a code module asks for nothing, and says the module is given without asking', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'given', definition: app({}), intent: 'count with a module' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  const lines = permissionLines(made.text);
  assert.equal(lines[0], 'The app asks the person for nothing here: what it requests, this host gives it without asking:');
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[1]!, /^- required, given without asking \(it runs in a sandbox, with no network and no access to your files\): math: .*Not asked: it runs in a sandbox, with no network and no access to your files\.$/, lines[1]);
  assert.doesNotMatch(made.text, /asked as the app first opens/);
  // The look's own account says the same of the request.
  const looked = await c.call('look_at_app', { name: 'given' });
  assert.match(looked.text, /\nasked:\n {2}math \(required\): given without asking\n/);
});

test('a code module beside a request that is asked: each line says what is true of its request', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'given', definition: app(NOTIFY_REQUIRED), intent: 'count and tell' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  const lines = permissionLines(made.text);
  assert.equal(lines[0], 'What the person will be asked to allow, in the app\'s page (only they can allow it), and what this host gives the app without asking:');
  assert.equal(lines.length, 3, lines.join('\n'));
  assert.match(lines.find((l) => l.includes(' math: '))!, /^- required, given without asking \(it runs in a sandbox, with no network and no access to your files\): math: .*Not asked: it runs in a sandbox, with no network and no access to your files\.$/);
  assert.match(lines.find((l) => l.includes(' tellMe: '))!, /^- required, asked as the app first opens: tellMe: /);
});

test('an app with only an optional request: asked when something first needs it, under the sentence as it was', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'given', definition: app(NOTIFY_OPTIONAL, false), intent: 'count and tell' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  const lines = permissionLines(made.text);
  assert.deepEqual(lines.slice(0, 1), ['What the person will be asked to allow, in the app\'s page (only they can allow it):']);
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[1]!, /^- optional, asked when something first needs it: tellMe: /);
});

test('a change that mends an app kept unfinished answers as create_app does, with the module given without asking', async (t) => {
  const c = await connected(t);
  const broken = app({});
  (broken['actions'] as Record<string, Record<string, unknown>>)['add']!['steps'] = [{ set: 'state.missing', to: 1 }];
  const kept = await c.call('create_app', { name: 'given', definition: broken, intent: 'count with a module' });
  assert.match(kept.text, /kept, unfinished/, kept.text.slice(0, 400));
  const mended = await c.call('change_app', { name: 'given', patch: [{ op: 'replace', path: '/actions/add/steps', value: [{ code: 'addOne', with: { n: '=state.n' }, as: 'r' }, { set: 'state.n', to: '=r' }] }], intent: 'mend the action' });
  assert.equal(mended.isError, false, mended.text.slice(0, 600));
  const lines = permissionLines(mended.text);
  assert.equal(lines[0], 'The app asks the person for nothing here: what it requests, this host gives it without asking:');
  assert.match(lines[1]!, /^- required, given without asking \(it runs in a sandbox, with no network and no access to your files\): math: /);
});

test('a request whose every scope its provider keeps inside the app is given without asking, beside a code module', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'given', definition: app(NOTIFY_SELF), intent: 'count and tell me' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  const lines = permissionLines(made.text);
  assert.equal(lines[0], 'The app asks the person for nothing here: what it requests, this host gives it without asking:');
  assert.equal(lines.length, 3, lines.join('\n'));
  assert.match(lines.find((l) => l.includes(' tellMe: '))!, /^- optional, given without asking \(notices are shown inside this app\): tellMe: .*Not asked: notices are shown inside this app\.$/);
});

test('for a client shown apps in the chat, the person is asked in the app where they use it, and the module is given without asking', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS);
  const made = await c.call('create_app', { name: 'given', definition: app(NOTIFY_REQUIRED), intent: 'count and tell' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  const lines = permissionLines(made.text);
  assert.equal(lines[0], 'What the person will be asked to allow, in the app where they use it (only they can allow it), and what this host gives the app without asking:');
  assert.match(lines.find((l) => l.includes(' math: '))!, /^- required, given without asking \(it runs in a sandbox, with no network and no access to your files\): math: /);
  assert.match(lines.find((l) => l.includes(' tellMe: '))!, /^- required, asked as the app first opens: tellMe: /);
});

test('a change that adds a code module tells the person of it, and does not say the app asks them about it', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'given', definition: app(NOTIFY_OPTIONAL, false), intent: 'count and tell' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  const changed = await c.call('change_app', {
    name: 'given',
    patch: [
      { op: 'add', path: '/code', value: { addOne: ADD_ONE } },
      { op: 'add', path: '/grants/math', value: { code: 'addOne', reason: 'Adds one, inside the app.' } },
      { op: 'replace', path: '/actions/add/steps', value: [{ code: 'addOne', with: { n: '=state.n' }, as: 'r' }, { set: 'state.n', to: '=r' }] },
    ],
    intent: 'count with a module',
  });
  assert.equal(changed.isError, false, changed.text.slice(0, 600));
  const lines = changed.text.split('\n');
  const at = lines.indexOf('Tell the person:');
  assert.ok(at >= 0, changed.text);
  const told = lines.slice(at, lines.findIndex((l, i) => i > at && l.startsWith('Tell the person each of these')));
  // The explanation says nobody is asked for a code module, so the line that the app asks the person is left out.
  assert.ok(told.some((l) => /Nobody is asked for it, because the code runs in the host.s sandbox/.test(l)), told.join('\n'));
  assert.ok(!told.some((l) => /asks the person about this/.test(l)), told.join('\n'));

  // A request that is asked keeps the line.
  const widened = await c.call('change_app', { name: 'given', patch: [{ op: 'replace', path: '/grants/tellMe/required', value: true }], intent: 'tell always' });
  assert.equal(widened.isError, false, widened.text.slice(0, 600));
  if (widened.text.includes('Tell the person:')) assert.doesNotMatch(widened.text, /Nobody is asked for it/);
});
