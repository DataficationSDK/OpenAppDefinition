/** Shared setup for the tests of the drafts store and the tool server: a drafts folder of a test's own, and small apps. */
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { History } from '@openappdefinition/core';
import { openDrafts } from '../src/drafts.ts';
import type { Drafts } from '../src/drafts.ts';

export const here = dirname(fileURLToPath(import.meta.url));
export const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
export const AGENT = { kind: 'agent' as const, id: 'test-client' };

/** Folders of the tests here, removed again as the test process ends. */
const made = new Set<string>();
process.once('exit', () => {
  for (const root of made) rmSync(root, { recursive: true, force: true });
});

/**
 * A folder of the test's own, removed when it ends; `drafts` is the drafts folder inside it, not yet made.
 * The folder is removed before what the test started later is ended, since the test's end runs its cleanups in the
 * order they were made: a process or an app that is still writing into it then is no failure of the test here, the
 * helpers that start them remove what they wrote once they have ended, and whatever is left is removed again as the
 * test process ends.
 */
export function tempRoot(t: { after(fn: () => void): void }): { root: string; drafts: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oad-drafts-')));
  made.add(root);
  t.after(() => {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (e) {
      if ((e as { code?: unknown }).code !== 'ENOTEMPTY') throw e;
    }
  });
  return { root, drafts: join(root, 'drafts') };
}

export async function tempDrafts(t: { after(fn: () => void): void }, options: { maxDefinitionBytes?: number } = {}): Promise<{ root: string; folder: string; drafts: Drafts }> {
  const { root, drafts } = tempRoot(t);
  return { root, folder: drafts, drafts: await openDrafts({ folder: drafts, ...options }) };
}

/** The smallest counting app: one number, one button, one screen. */
export function counter(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.counter',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts presses.' },
    uses: { catalogs: { core: CORE } },
    state: { count: { type: 'integer', initial: 0, description: 'Presses so far.' } },
    actions: { add: { description: 'Count one more.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Counter',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Count ${state.count}`' } },
                { control: 'core:button', props: { label: 'Add one' }, on: { press: { run: 'add' } } },
              ],
            },
          },
        },
      },
    },
    ...extra,
  };
}

/**
 * A counter with `n` actions that each send a notification: quick to check
 * and to look at, but working out what a change of it does takes time that
 * grows with the square of `n` (about a second at 2000 on a quiet machine).
 */
export function slow(n: number): Record<string, unknown> {
  const actions: Record<string, unknown> = { add: { description: 'Count one more.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } };
  for (let i = 0; i < n; i++) actions[`tell${i}`] = { description: 'Tell.', steps: [{ call: 'notify.send', with: { title: 'x', body: 'y' }, onError: [] }] };
  return counter({
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you.' } },
    grants: { reminders: { capability: 'notify', scopes: ['notify.self'], reason: 'Tell you.', required: false } },
    actions,
  });
}

/** Waits until `ready` holds, checking every 10 ms, for at most `ms`; fails with `what` when it never does. */
export async function until(ready: () => boolean, what: string, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A patch that adds a required permission to read a web service, which the person must allow in the app's page. */
export const ADD_PERMISSION = [
  { op: 'add', path: '/capabilities', value: { weather: { contract: 'core:http', description: 'The weather service.', config: { origin: 'https://weather.example.com' } } } },
  { op: 'add', path: '/grants', value: { readForecast: { capability: 'weather', scopes: ['http.read'], reason: 'Read the forecast for your city.' } } },
];

/** A definition that fails its checks with a diagnostic that quotes nothing private. */
export function broken(): Record<string, unknown> {
  return counter({ actions: { add: { description: 'Count one more.', confirm: 'yes please', steps: [{ set: 'state.count', to: '=state.count + 1' }] } } });
}

export function readHistoryFile(folder: string, name: string): History {
  return JSON.parse(readFileSync(join(folder, name, 'app.oad.history.json'), 'utf8')) as History;
}

export function readDefinition(folder: string, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(folder, name, 'app.oad.json'), 'utf8')) as Record<string, unknown>;
}

/** The entries of a folder, sorted. */
export function listing(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}
