/**
 * The memory host on its own: what it gives without options, and what a
 * caller may give in place of what Node gives a look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { LookClock, memoryHost, plainWording, refusingCodeRunner } from '../src/memory-host.ts';
import type { MemorySource } from '../src/memory-host.ts';

const root = new URL('../../../', import.meta.url);
const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

function source(definition: unknown): MemorySource {
  const registry = new MemoryRegistry();
  registry.tryAdd(json('catalogs/core/core.oadcatalog.json'));
  registry.tryAdd(json('catalogs/core/default.oaddesign.json'));
  const checked = check(definition, registry);
  assert.ok(checked.ok && checked.linked !== undefined);
  return { linked: checked.linked, registry, sample: undefined, people: [{ id: 'local-user', name: 'You', roles: undefined, owner: true }] };
}

/** An app with one action that saves a file: a step the person takes. */
const saver = (): Definition =>
  ({
    oad: '0.2',
    id: 'com.example.saver',
    version: '1.0.0',
    meta: { name: 'Saver', description: 'Saves a note.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { files: { contract: 'core:files', description: 'Save files.' }, notify: { contract: 'core:notify', description: 'Remind you.' } },
    grants: { save: { capability: 'files', scopes: ['files.save'], reason: 'Save a note.', required: false }, remind: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Remind you.', required: true } },
    state: { said: { type: 'string', initial: 'Nothing yet.' } },
    actions: { saveOne: { description: 'Save a note.', steps: [{ call: 'files.save', with: { name: 'note.txt', content: 'hello', as: 'text' } }, { set: 'state.said', to: 'Saved.' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Saver', body: { control: 'core:text', props: { value: '=state.said' } } } } } },
  }) as unknown as Definition;

test('without options a code module is refused with code.unsupported when it is called, never when the app opens', async () => {
  const runner = refusingCodeRunner();
  assert.equal(runner.validate, undefined);
  await assert.rejects(runner.run({ runtime: 'js', source: 'export default () => 1' }, {}), (e: unknown) => (e as { code?: unknown }).code === 'code.unsupported');
});

test('the env, the wording of a request and the answer to a step come from the options; steps are counted either way', async () => {
  const asked: string[] = [];
  const host = memoryHost(source(saver()), {
    now: '2026-03-02T09:00:00Z',
    decline: new Set(),
    askOptional: 'later',
    env: { timeZone: 'Europe/Lisbon', locale: 'pt-PT', hostName: 'oad-screen' },
    wording: (r) => `asked ${r.key}`,
    interactions: {
      ask(request) {
        asked.push(String((request as { interaction?: { kind?: unknown } }).interaction?.kind));
        return { done: false };
      },
    },
  });
  const owner = { id: 'local-user', kind: 'person' as const, name: 'You', roles: [], onBehalfOf: null };
  const loaded = await host.host.load(saver(), { principal: owner, instance: 'i', device: 'browser' });
  assert.ok(loaded.ok);
  await loaded.app.open('visual');
  assert.equal(loaded.app.evaluate('=env.timezone'), 'Europe/Lisbon');
  assert.equal(loaded.app.evaluate('=env.locale'), 'pt-PT');
  const result = await loaded.app.invoke('saveOne', {}, { surface: 'visual', principal: owner } as never);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(asked, ['saveFile'], 'the caller answered the step');
  assert.equal(host.interactions.get('saveFile'), 1, 'and it was counted');
  assert.equal(host.asked[0]?.text, 'asked remind', 'a request is worded as the caller words it');
  await loaded.app.dispose();
  host.dispose();
  assert.equal(plainWording({ key: 'a\u0007b', reason: 'c\nd' } as never), 'a b: c d');
});

test('the clock tells a listener when a timer that is not a refresh of env is set, until it stops listening', () => {
  const clock = new LookClock('2026-03-02T09:00:00Z');
  const heard: number[] = [];
  const stop = clock.listen((due) => heard.push(due));
  clock.setTimer(() => {}, 1000);
  clock.setTimer(() => {}, 60_000, 'instance:env');
  stop();
  clock.setTimer(() => {}, 5);
  assert.deepEqual(heard, [Date.parse('2026-03-02T09:00:01Z')]);
  // A listener that throws does not undo the timer.
  clock.listen(() => {
    throw new Error('no');
  });
  clock.setTimer(() => {}, 1);
  assert.equal(clock.things().size, 3);
});
