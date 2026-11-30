/**
 * Small apps written for the tests of `look`, and helpers to see that a look
 * leaves nothing behind.
 */
import { after } from 'node:test';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { look } from '../src/look.ts';

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../..');
export const EXAMPLES = ['component-gallery', 'expense-agent', 'five-in-a-row', 'grid-sketch', 'orrery', 'purchase-approval', 'rosette', 'site-inspection', 'slide', 'stackfall', 'support-dashboard', 'support-dashboard-premium', 'trip-planner', 'trip-savings', 'word-game'];

export function exampleDefinition(name: string): string {
  return join(repo, 'examples', name, `${name}.oad.json`);
}

/** The source of an example as a look takes it: trip planner includes trip savings from the folder beside it, which a look reads only when it is in the registry. */
export function exampleSource(name: string): { definition: string; registry?: string[] } {
  const definition = exampleDefinition(name);
  return name === 'trip-planner' ? { definition, registry: [join(repo, 'examples', 'trip-savings')] } : { definition };
}

/**
 * Trip savings beside a sample whose bank lists every deposit of the
 * example's starting data as a fixed answer, the same whatever the clock, so
 * a screen shows money saved and rows to press: a copy of its definition in a
 * folder of its own, removed when the test file ends.
 */
export function tripSavingsWithFixedBank(): { definition: string; registry: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'oad-look-trip-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const definition = join(dir, 'trip-savings.oad.json');
  copyFileSync(exampleDefinition('trip-savings'), definition);
  const sample = JSON.parse(readFileSync(join(repo, 'examples', 'trip-savings', 'sample-data.json'), 'utf8')) as { bank: { $demo: { transactions: unknown[] } } };
  writeFileSync(join(dir, 'sample-data.json'), JSON.stringify({ bank: { listTransactions: sample.bank.$demo.transactions } }));
  return { definition, registry: [join(repo, 'examples', 'catalogs')] };
}

export const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
export const NOW = '2026-11-13T12:00:00Z';

/** Writes a definition (and a sample document, when given) into a folder of its own, removed after the test. Returns the definition's path. */
export function writeApp(t: { after(fn: () => void): void }, definition: unknown, sample?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-look-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'app.oad.json');
  writeFileSync(path, JSON.stringify(definition, null, 2));
  if (sample !== undefined) writeFileSync(join(dir, 'sample-data.json'), JSON.stringify(sample));
  return path;
}

/** The names in a folder, sorted. */
export function listing(dir: string): string[] {
  return readdirSync(dir).sort();
}

/** The resources that keep the event loop alive, counted by kind. */
export function resources(): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of process.getActiveResourcesInfo()) out.set(r, (out.get(r) ?? 0) + 1);
  return out;
}

/** Resources that are there now and were not before, after the loop has turned a few times. */
export async function leftovers(before: Map<string, number>): Promise<string[]> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  const out: string[] = [];
  for (const [kind, n] of resources()) {
    const extra = n - (before.get(kind) ?? 0);
    if (extra > 0) out.push(`${extra} ${kind}`);
  }
  return out;
}

function view(title: string, children: unknown[]): Record<string, unknown> {
  return { title, body: { control: 'core:stack', children } };
}

function button(label: string, action: string): Record<string, unknown> {
  return { control: 'core:button', props: { label }, on: { press: { run: action } } };
}

/**
 * An app that asks for the web and calls it, sends a notification, sets a
 * wake-up and asks for a file to be chosen. Each act writes what happened
 * into the line at the top.
 */
export function safetyApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-safety',
    version: '1.0.0',
    meta: { name: 'Errands', description: 'Fetches, notifies, reminds and picks files.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      web: { contract: 'core:http', description: 'A weather service.', config: { origin: 'https://api.example.com' } },
      notify: { contract: 'core:notify', description: 'Tells you things.' },
      clock: { contract: 'core:scheduler', description: 'Wakes the app at a time.' },
      files: { contract: 'core:files', description: 'Your files.' },
    },
    grants: {
      weather: { capability: 'web', scopes: ['http.read'], reason: 'Reads the weather.' },
      tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you when it is done.', required: false },
      wakeMe: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Reminds you in an hour.', required: false },
      myFiles: { capability: 'files', scopes: ['files.pick'], reason: 'Keeps a file you choose.' },
    },
    state: {
      line: { type: 'string', initial: 'nothing yet', description: 'What happened last.' },
    },
    actions: {
      fetch: { description: 'Read the weather.', steps: [{ call: 'web.get', with: { path: '/today' }, as: 'r', onError: [{ set: 'state.line', to: '=`web: ${error.message}`' }] }] },
      tell: { description: 'Send a notification.', steps: [{ call: 'notify.send', with: { title: 'Done' } }, { set: 'state.line', to: 'notified' }] },
      remind: { description: 'Remind me in an hour.', steps: [{ call: 'clock.wakeAt', with: { key: 'reminder', at: '=addDuration(env.now, "PT1H")' } }, { set: 'state.line', to: 'reminder set' }] },
      choose: { description: 'Choose a file.', steps: [{ call: 'files.pick', with: {}, as: 'chosen' }, { set: 'state.line', to: '=`chose ${size(chosen)}`' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: view('Errands', [
            { control: 'core:text', props: { value: '=state.line' } },
            button('Fetch', 'fetch'),
            button('Notify', 'tell'),
            button('Remind', 'remind'),
            button('Choose', 'choose'),
          ]),
        },
      },
    },
  };
}

/** The shortest time limit a look takes, in milliseconds. */
export const SHORTEST_LIMIT_MS = 3000;

/**
 * How long starting a look takes on this computer now, in milliseconds: the
 * longer of two looks at an app that spins as soon as it opens, as their
 * failures tell it, or the shortest limit when a look did not even start
 * within it. Starting a look counts against its time limit, and it takes
 * longer the busier the computer is.
 */
export async function startingMs(t: { after(fn: () => void): void }): Promise<number> {
  const definition = stuckApp();
  (definition['rules'] as Record<string, unknown>)['onOpen'] = { description: 'Spins as the app opens.', when: { lifecycle: 'open' }, do: [{ run: 'spin' }] };
  const path = writeApp(t, definition);
  let longest = 0;
  for (let i = 0; i < 2; i++) {
    const r = await look({ definition: path }, { now: NOW, timeoutMs: SHORTEST_LIMIT_MS });
    const took = /starting the look took (\d+) ms of it/.exec(r.failure ?? '');
    longest = Math.max(longest, took === null ? SHORTEST_LIMIT_MS : Number(took[1]));
  }
  return longest;
}

/**
 * A time limit for a test of what a look does at its limit: in whole
 * seconds, at least `least` and at most `most`, and at least `times` the
 * time starting a look takes now, so that how busy the computer is does not
 * decide what the look reached by its limit.
 */
export function limitFor(startMs: number, least: number, times = 3, most = 60_000): number {
  return Math.min(most, Math.max(least, Math.ceil((times * startMs) / 1000) * 1000));
}

/** An app with a module that never returns, run by a button, and a rule that keeps writing. */
export function stuckApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-stuck',
    version: '1.0.0',
    meta: { name: 'Stuck', description: 'Never finishes.' },
    uses: { catalogs: { core: CORE } },
    grants: { spinning: { code: 'spin', reason: 'Runs a module that never ends.' } },
    code: {
      spin: { description: 'Never returns.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { for (;;) {} }', limits: { timeMs: 10000 } },
    },
    state: {
      n: { type: 'integer', initial: 0, description: 'Counts.' },
      spun: { type: 'integer', initial: 0, description: 'What the module gave.' },
    },
    actions: {
      spin: { description: 'Run the module that never ends.', steps: [{ code: 'spin', with: {}, as: 'r' }, { set: 'state.spun', to: '=r' }] },
      bump: { description: 'Count one.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
    },
    rules: {
      again: { description: 'Counts again whenever the count changes.', when: { changes: 'state.n' }, do: [{ set: 'state.n', to: '=state.n + 1' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: view('Stuck', [{ control: 'core:text', props: { value: '=`count ${state.n} spun ${state.spun}`' } }, button('Spin', 'spin'), button('Bump', 'bump')]),
        },
      },
    },
  };
}

/** An app whose one view lists `rows` rows of text. */
export function longApp(rows: number): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-long',
    version: '1.0.0',
    meta: { name: 'Long', description: 'A very long list.' },
    uses: { catalogs: { core: CORE } },
    state: { rows: { type: 'integer', initial: rows, description: 'How many rows.' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: view('Long', [{ control: 'core:text', each: { in: 'range(state.rows)', as: 'i' }, props: { value: '=`row ${i}`' } }]),
        },
      },
    },
  };
}

/** An app with a node whose text cannot be worked out, and a button whose action fails. */
export function brokenApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-broken',
    version: '1.0.0',
    meta: { name: 'Broken', description: 'Draws an error.' },
    uses: { catalogs: { core: CORE } },
    state: { items: { type: { type: 'array', items: { type: 'string' } }, initial: [], description: 'Nothing in it.' } },
    actions: { refuse: { description: 'Always fails.', steps: [{ fail: 'demo.refused', message: 'This always fails.' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: view('Broken', [{ control: 'core:text', id: 'bad', props: { value: '=state.items[3]' } }, button('Refuse', 'refuse')]),
        },
      },
    },
  };
}

/** The text of a line with every JSON string in it emptied: what the look says in its own words. */
export function own(line: string): string {
  // An offer told by its number where a long text could not be offered is an offer all the same.
  return line.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/"":\d+/g, '"":""');
}

/** The JSON objects a line holds outside its quoted texts, as written: the ready acts it offers. */
export function offers(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    if (c === '"') {
      i++;
      while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    if (c === '{' && line[i + 1] === '"') {
      // An object written as JSON: to its matching brace, its texts skipped.
      let depth = 0;
      let j = i;
      for (; j < line.length; j++) {
        const d = line[j]!;
        if (d === '"') {
          j++;
          while (j < line.length && line[j] !== '"') j += line[j] === '\\' ? 2 : 1;
        } else if (d === '{') depth++;
        else if (d === '}' && --depth === 0) break;
      }
      out.push(line.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** The text each entry of `slowToOpenApp` matches against: a million characters, the most an entry's budget can pay to build and match. */
const SLOW_TEXT_LENGTH = 1_000_000;

/**
 * An app with `entries` derived entries, each shown on the first screen,
 * each of which builds a text of a million characters and matches a pattern
 * of weight 24 against it. One evaluation costs about 96000 of its budget of
 * 100000 units, so it is allowed and runs to its end; the budget bounds each
 * evaluation alone, and nothing but the time limit bounds how many there
 * are. The time the app takes to open grows with the number of entries, all
 * of it in one thread without a pause.
 */
export function slowToOpenApp(entries: number): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  const children: unknown[] = [];
  for (let i = 0; i < entries; i++) {
    // Each entry pads a text of its own, so no two evaluations are the same.
    state[`m${i}`] = { type: 'boolean', derive: `matches(padStart('${i}', ${SLOW_TEXT_LENGTH}, 'a'), 'a{23}c')`, description: 'Whether a long text holds the pattern.' };
    children.push({ control: 'core:text', props: { value: `=string(state.m${i})` } });
  }
  return {
    oad: '0.2',
    id: 'com.example.look-slow-to-open',
    version: '1.0.0',
    meta: { name: 'Slow to open', description: 'Works out many costly values as it opens.' },
    uses: { catalogs: { core: CORE } },
    state,
    surfaces: { visual: { start: 'home', views: { home: view('Slow to open', children) } } },
  };
}
