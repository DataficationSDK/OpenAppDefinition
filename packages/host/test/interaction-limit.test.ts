import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ManualClock } from '@openappdefinition/runtime';
import { runApp } from '../src/index.ts';
import { runtimeBounds } from '../src/run.ts';
import { CORE, HeadlessPage, addressOf, byId, tempDir, writeApp } from './helpers.ts';

/** An app that asks its person to choose a file. */
function pickApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.pick',
    version: '1.0.0',
    meta: { name: 'Pick', description: 'Counts the files you choose.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { files: { contract: 'core:files', description: 'Your files.' } },
    grants: { myFiles: { capability: 'files', scopes: ['files.pick'], reason: 'To count the files you choose.' } },
    state: { picked: { type: 'integer', initial: -1, scope: 'user', description: 'How many files were chosen last.' } },
    actions: { choose: { description: 'Choose a file.', steps: [{ call: 'files.pick', with: {}, as: 'files' }, { set: 'state.picked', to: '=size(files)' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Pick',
            body: { control: 'core:stack', children: [{ control: 'core:button', id: 'choose', props: { label: 'Choose' }, on: { press: { run: 'choose' } } }] },
          },
        },
      },
    },
  };
}

test("the runtime is given the host's time for a person's own step as the limit of an interactive call", () => {
  assert.deepEqual(runtimeBounds(undefined, 45_000), { interactiveTimeoutMs: 45_000 });
  assert.deepEqual(runtimeBounds({ maxSessions: 9 }, 70_000), { maxSessions: 9, interactiveTimeoutMs: 70_000 });
});

test('a step the person takes is not cut off at the call limit: it ends when timeouts.interactionMs runs out', async (t) => {
  const dir = tempDir(t);
  const clock = new ManualClock('2026-11-25T09:00:00Z');
  const running = await runApp({ definition: writeApp(dir, pickApp()), data: join(dir, 'data'), clock, timeouts: { interactionMs: 45_000 }, people: [{ id: 'ana', name: 'Ana' }] });
  t.after(() => running.close());
  const page = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => page.close());
  await page.waitFor(() => page.open('approve').length > 0 || page.status?.['state'] === 'ready', 10_000, 'the sheet or the app');
  for (const req of page.open('approve')) await page.answer(req['id'], { myFiles: {} });
  await page.ready();
  const pressed = page.session!.event(byId(page.tree(), 'choose').key, 'press', {});
  const step = await page.nextRequest('interaction');
  // Past the runtime's call limit (30000 ms), then to the time the host gives a person for their step:
  // the call ends there, and its words say which limit ended it, so a call ended at 30000 ms fails the test.
  clock.advance(30_001);
  clock.advance(45_000 - 30_001);
  let bound: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => (bound = setTimeout(() => resolve('late'), 10_000)));
  const r = (await Promise.race([pressed, late])) as { ok: boolean; error?: { message: string } } | 'late';
  clearTimeout(bound);
  assert.notEqual(r, 'late', 'the press ends once timeouts.interactionMs has passed on the app clock');
  if (r === 'late') return;
  assert.equal(r.ok, false);
  assert.match(r.error!.message, /files\.pick did not answer within 45000 ms/);
  await page.waitFor(() => page.host.some((m) => m.type === 'withdrawn' && m['id'] === step['id']), 10_000, 'the step withdrawn');
});
