/**
 * The playground: runs an example app entirely in this page, in the shell
 * a person would use. The runtime's `Host`, the reference and scripted
 * providers with the example's sample data, the code worker, the shell (its
 * sheet, its prompts, App info and the person's own steps), the presenter's
 * session and the painter all run here; nothing runs on a server. State
 * lives in memory and is gone when the page closes.
 *
 * `?example=<name>` chooses the example, `?mode=dark` or `?mode=light` the
 * colour mode (the system's otherwise), `?people=2` opens a second person's
 * session on the same instance beside the first, and `?developer=1` adds the
 * developer part to App info. The developer controls sit in the page under
 * the shells, outside every shell and never over one.
 */
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import type { Principal } from '@openappdefinition/grants';
import { providersFor } from '@openappdefinition/providers';
import { Host } from '@openappdefinition/runtime';
import type { CodeRunner } from '@openappdefinition/runtime';
import { clean, createShellRouter, createWorkerCodeRunner, elements, mountLocalApp, webControls } from '../src/index.ts';
import type { LocalApp, WorkerCodeRunner } from '../src/index.ts';

/** The examples with a visual surface, as the build writes them to `examples/<name>.json`. */
const EXAMPLES: { name: string; title: string }[] = [
  { name: 'support-desk', title: 'Support desk (with sections)' },
  { name: 'support-dashboard', title: 'Support dashboard' },
  { name: 'support-dashboard-premium', title: 'Support dashboard with a paid chart' },
  { name: 'trip-planner', title: 'Trip planner' },
  { name: 'trip-savings', title: 'Trip savings' },
  { name: 'purchase-approval', title: 'Purchase approval' },
  { name: 'site-inspection', title: 'Site inspection' },
  { name: 'word-game', title: 'Word game' },
  { name: 'expense-agent', title: 'Expense filing' },
];

interface Bundle {
  definition: Definition;
  documents: unknown[];
  sample: Record<string, Record<string, unknown>>;
}

const PEOPLE: Principal[] = [
  { id: 'pat', kind: 'person', name: 'Pat Example', roles: [], onBehalfOf: null },
  { id: 'sam', kind: 'person', name: 'Sam Example', roles: [], onBehalfOf: null },
];

const doc = document;
const { h } = elements(doc);
const params = new URLSearchParams(location.search);
const chosen = EXAMPLES.find((x) => x.name === params.get('example')) ?? (EXAMPLES[0] as { name: string; title: string });
const asked = params.get('mode');
const mode = asked === 'dark' || asked === 'light' ? asked : 'auto';
const people = params.get('people') === '2' ? 2 : 1;
const developer = params.get('developer') === '1';
if (mode !== 'auto') doc.documentElement.setAttribute('data-mode', mode);
else if (matchMedia('(prefers-color-scheme: dark)').matches) doc.documentElement.setAttribute('data-mode', 'dark');

const stage = doc.getElementById('stage') as HTMLElement;
stage.setAttribute('data-people', String(people));
const devBody = doc.getElementById('dev-body') as HTMLElement;
const status = h('p', { class: 'pg-status', attrs: { role: 'status', 'aria-live': 'polite' } });
const setStatus = (text: string): void => {
  status.textContent = text;
};
const opened: LocalApp[] = [];
let codeRuns = 0;

/** The developer controls: which example, a second person, the colour mode, the developer part of App info. */
function buildDev(): void {
  const go = (patch: Record<string, string | null>): void => {
    const next = new URLSearchParams(location.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    location.search = next.toString();
  };
  const select = h('select', null, EXAMPLES.map((x) => h('option', { attrs: { value: x.name }, props: { selected: x.name === chosen.name } }, x.title)));
  select.addEventListener('change', () => go({ example: select.value }));
  const second = h('button', { attrs: { type: 'button', 'aria-pressed': people === 2 ? 'true' : 'false', 'data-dev': 'people' } }, 'A second person beside');
  second.addEventListener('click', () => go({ people: people === 2 ? null : '2' }));
  const dev = h('button', { attrs: { type: 'button', 'aria-pressed': developer ? 'true' : 'false', 'data-dev': 'developer' } }, 'Developer part in App info');
  dev.addEventListener('click', () => go({ developer: developer ? null : '1' }));
  const modeButton = (m: 'light' | 'dark'): HTMLElement => {
    const b = h('button', { attrs: { type: 'button', 'aria-pressed': mode === m ? 'true' : 'false' } }, m === 'light' ? 'Light' : 'Dark');
    b.addEventListener('click', () => go({ mode: mode === m ? null : m }));
    return b;
  };
  devBody.append(h('label', null, 'Example', select), second, dev, h('div', { attrs: { role: 'group', 'aria-label': 'Colour mode' }, class: 'pg-modes' }, modeButton('light'), modeButton('dark')), status);
}

async function bundle(name: string): Promise<Bundle> {
  const response = await fetch(new URL(`examples/${encodeURIComponent(name)}.json`, location.href), { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`the example could not be loaded (${response.status})`);
  return (await response.json()) as Bundle;
}

/** A code runner backed by the worker that counts finished runs, so a browser check can see code ran through it. */
function countingRunner(inner: WorkerCodeRunner): CodeRunner {
  return {
    validate: (m) => inner.validate(m),
    run: async (m, input, limits) => {
      const out = await inner.run(m, input, limits);
      codeRuns++;
      doc.body.setAttribute('data-code-runs', String(codeRuns));
      return out;
    },
    dispose: () => inner.dispose(),
  };
}

function topView(app: LocalApp | undefined): string {
  const s = app?.session?.current();
  return s === undefined ? '' : (s.views[s.views.length - 1]?.view ?? '');
}

async function main(): Promise<void> {
  buildDev();
  setStatus(`Loading ${chosen.title}…`);
  const data = await bundle(chosen.name);
  const registry = new MemoryRegistry();
  for (const d of data.documents) registry.tryAdd(d);
  const checked = check(data.definition, registry);
  if (checked.linked === undefined) throw new Error('the example does not pass the host’s checks');
  let n = 0;
  const router = createShellRouter();
  const set = providersFor(checked.linked, { sample: data.sample as never, interactions: router.interactions, newId: () => `pg-${Date.now().toString(36)}-${++n}`, directory: { people: PEOPLE.map((p) => ({ id: p.id, name: p.name ?? p.id })) } });
  const runner = countingRunner(createWorkerCodeRunner({ workerUrl: new URL('code-worker.js', location.href), wasmUrl: 'quickjs.wasm' }));
  const host = new Host({ registry, providers: set.providers, approver: router.approver, codeRunner: runner, controls: webControls, isHostReference: set.isHostReference });
  const nameOf = (id: string): string | undefined => PEOPLE.find((p) => p.id === id)?.name;
  const open = (who: Principal): Promise<LocalApp> =>
    mountLocalApp(stage, {
      host,
      router,
      definition: data.definition,
      load: { principal: who, instance: 'playground', device: 'browser' },
      files: set.files,
      registry,
      nameOf,
      developer,
      mode,
      paint: { assets: './' },
    });
  const first = await open(PEOPLE[0] as Principal);
  opened.push(first);
  if (first.app !== undefined && people === 2) {
    host.admit(first.app.ref, PEOPLE[1] as Principal);
    opened.push(await open(PEOPLE[1] as Principal));
  }
  if (first.app === undefined) {
    setStatus('The app did not open.');
    doc.body.setAttribute('data-ready', 'failed');
    return;
  }
  doc.title = `${clean(first.shell.identity.name, 80)} · OAD playground`;
  await first.session?.settled();
  setStatus(people === 2 ? `${chosen.title} is open for Pat and for Sam on one instance.` : `${chosen.title} is running in this page.`);
  doc.body.setAttribute('data-ready', 'yes');
  first.session?.subscribe(() => doc.body.setAttribute('data-view', topView(first)));
  doc.body.setAttribute('data-view', topView(first));
  addEventListener('pagehide', () => {
    for (const a of opened) void a.dispose();
  });
}

main().catch((e: unknown) => {
  setStatus(`The playground could not run this example: ${clean(e instanceof Error ? e.message : String(e), 300)}`);
  doc.body.setAttribute('data-ready', 'failed');
});
