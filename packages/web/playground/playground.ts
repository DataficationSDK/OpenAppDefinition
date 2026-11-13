/**
 * The playground: runs an example app entirely in this page. The runtime's
 * `Host`, the reference and scripted providers with the example's sample
 * data, the code worker, the permission sheet, the confirmation dialog, the
 * presenter's session and the painter all run here; nothing runs on a
 * server. State lives in memory and is gone when the page closes.
 *
 * `?example=<name>` chooses the example and `?mode=dark` the dark mode.
 * The bar above the app region is the host's own: it is outside the app
 * region and the app cannot draw over it.
 */
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition, Linked } from '@openappdefinition/core';
import type { Principal } from '@openappdefinition/grants';
import { explain } from '@openappdefinition/inspect';
import { providersFor } from '@openappdefinition/providers';
import { Host } from '@openappdefinition/runtime';
import type { App, CodeRunner, LoadResult } from '@openappdefinition/runtime';
import { createSession } from '@openappdefinition/view';
import type { LocalSession } from '@openappdefinition/view';
import {
  auditView,
  clean,
  createApprover,
  createConfirm,
  createHostRoot,
  createWorkerCodeRunner,
  elements,
  explanationView,
  mount,
  reportView,
  uniqueId,
  webControls,
} from '../src/index.ts';
import type { FileAccess, FileRefLike, HostRoot, Mounted, WorkerCodeRunner } from '../src/index.ts';

/** The examples with a visual surface, as the build writes them to `examples/<name>.json`. */
const EXAMPLES: { name: string; title: string }[] = [
  { name: 'trip-planner', title: 'Trip planner' },
  { name: 'trip-savings', title: 'Trip savings' },
  { name: 'support-dashboard', title: 'Support dashboard' },
  { name: 'support-dashboard-premium', title: 'Support dashboard with a paid chart' },
  { name: 'purchase-approval', title: 'Purchase approval' },
  { name: 'site-inspection', title: 'Site inspection' },
  { name: 'word-game', title: 'Word game' },
];

interface Bundle {
  definition: Definition;
  documents: unknown[];
  sample: Record<string, Record<string, unknown>>;
}

const person: Principal = { id: 'pat', kind: 'person', name: 'Pat Example', roles: [], onBehalfOf: null };
const doc = document;
const { h } = elements(doc);
const params = new URLSearchParams(location.search);
const chosen = EXAMPLES.find((x) => x.name === params.get('example')) ?? (EXAMPLES[0] as { name: string; title: string });
let mode: 'light' | 'dark' = params.get('mode') === 'dark' ? 'dark' : params.get('mode') === 'light' ? 'light' : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
doc.documentElement.setAttribute('data-mode', mode);

const stage = doc.getElementById('stage') as HTMLElement;
const bar = doc.getElementById('bar') as HTMLElement;
const root: HostRoot = createHostRoot(stage, { mode, label: 'App' });

let loaded: LoadResult | undefined;
let linked: Linked | undefined;
let host: Host | undefined;
let session: LocalSession | undefined;
let painted: Mounted | undefined;
let app: App | undefined;
let codeRuns = 0;

const status = h('p', { class: 'pg-status', attrs: { role: 'status', 'aria-live': 'polite' } });
const setStatus = (text: string): void => {
  status.textContent = text;
};

// The host bar: which example, light or dark, and the host's views of the app.
function buildBar(): void {
  const selectId = uniqueId('example');
  const select = h('select', { attrs: { id: selectId } }, EXAMPLES.map((x) => h('option', { attrs: { value: x.name }, props: { selected: x.name === chosen.name } }, x.title)));
  select.addEventListener('change', () => {
    const next = new URLSearchParams({ example: select.value, mode });
    location.search = next.toString();
  });
  const light = h('button', { attrs: { type: 'button', 'aria-pressed': mode === 'light' ? 'true' : 'false', 'data-mode': 'light' } }, 'Light');
  const dark = h('button', { attrs: { type: 'button', 'aria-pressed': mode === 'dark' ? 'true' : 'false', 'data-mode': 'dark' } }, 'Dark');
  const setMode = (m: 'light' | 'dark'): void => {
    mode = m;
    doc.documentElement.setAttribute('data-mode', m);
    light.setAttribute('aria-pressed', m === 'light' ? 'true' : 'false');
    dark.setAttribute('aria-pressed', m === 'dark' ? 'true' : 'false');
    root.setMode(m);
    const next = new URLSearchParams(location.search);
    next.set('mode', m);
    history.replaceState(null, '', `?${next.toString()}`);
  };
  light.addEventListener('click', () => setMode('light'));
  dark.addEventListener('click', () => setMode('dark'));
  const explainButton = h('button', { attrs: { type: 'button', 'data-show': 'explanation' } }, 'Explanation');
  const reportButton = h('button', { attrs: { type: 'button', 'data-show': 'report' } }, 'Resolution report');
  const auditButton = h('button', { attrs: { type: 'button', 'data-show': 'audit' } }, 'Audit log');
  explainButton.addEventListener('click', () => {
    if (linked !== undefined) void showView('What this app is and does', explanationView(explain(linked), { document: doc, headingLevel: 3 }));
  });
  reportButton.addEventListener('click', () => {
    if (loaded !== undefined) void showView('What this host provides for the app', reportView(loaded.report, { document: doc, headingLevel: 3 }));
  });
  auditButton.addEventListener('click', () => {
    if (host === undefined) return;
    const h0 = host;
    const records = h0.audit.query({}).slice().reverse();
    void showView('What the app has done', auditView(records, { document: doc, why: (id) => h0.audit.why(id), limit: 200 }));
  });
  bar.append(
    h('span', { class: 'pg-brand' }, 'OAD playground'),
    h('span', { class: 'pg-field' }, h('label', { attrs: { for: selectId } }, 'Example'), select),
    h('span', { class: 'pg-group', attrs: { role: 'group', 'aria-label': 'Colour mode' } }, light, dark),
    h('span', { class: 'pg-spacer' }),
    h('span', { class: 'pg-group', attrs: { role: 'group', 'aria-label': 'Host views' } }, explainButton, reportButton, auditButton),
    status,
  );
}

/** One of the host's own views in a host dialog. */
function showView(title: string, content: HTMLElement): Promise<null> {
  return root.openDialog<null>({
    dismissValue: null,
    build(control) {
      const titleId = uniqueId('pg-dialog');
      const heading = h('h2', { class: 'oad-h2', attrs: { id: titleId, tabindex: -1 } }, title);
      const close = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'close' }, on: { click: () => control.done(null) } }, 'Close');
      return {
        content: elements(doc).fragment(
          h('div', { class: 'oad-dialog-head' }, h('div', { class: 'oad-grow oad-stack oad-stack--small' }, h('span', { class: 'oad-host-mark' }, 'Shown by this host'), heading)),
          h('div', { class: 'oad-dialog-body' }, content),
          h('div', { class: 'oad-dialog-foot' }, close),
        ),
        labelledBy: titleId,
        initialFocus: heading,
      };
    },
  }).result;
}

function hostMessage(text: string): void {
  root.app.replaceChildren(h('div', { class: 'oad-page oad-stack' }, h('p', { class: 'oad-strong' }, text)));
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

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml']);

async function main(): Promise<void> {
  buildBar();
  setStatus(`Loading ${chosen.title}…`);
  hostMessage('The app opens once you have reviewed what it may do.');
  const data = await bundle(chosen.name);
  const registry = new MemoryRegistry();
  for (const d of data.documents) registry.tryAdd(d);
  const checked = check(data.definition, registry);
  if (checked.linked === undefined) throw new Error('the example does not pass the host’s checks');
  linked = checked.linked;
  let n = 0;
  const set = providersFor(checked.linked, { sample: data.sample as never, newId: () => `pg-${Date.now().toString(36)}-${++n}` });
  const runner = countingRunner(createWorkerCodeRunner({ workerUrl: new URL('code-worker.js', location.href), wasmUrl: 'quickjs.wasm' }));
  host = new Host({ registry, providers: set.providers, approver: createApprover(root), codeRunner: runner, controls: webControls, isHostReference: set.isHostReference });
  loaded = await host.load(data.definition, { principal: person });
  if (!loaded.ok) {
    setStatus('The app did not open.');
    hostMessage(`The app did not open: ${clean(loaded.error.message, 300)} The resolution report says what was missing.`);
    doc.body.setAttribute('data-ready', 'failed');
    return;
  }
  app = loaded.app;
  const appRef = app.ref;
  await app.open('visual');
  const urls = new Map<string, string>();
  const files: FileAccess = {
    url(uri) {
      const known = urls.get(uri);
      if (known !== undefined) return known;
      const f = set.files.resolve(uri, appRef);
      if (f === undefined || !IMAGE_TYPES.has(f.mediaType)) return undefined;
      const url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: f.mediaType }));
      urls.set(uri, url);
      return url;
    },
    async add(chosenFiles) {
      const out: FileRefLike[] = [];
      for (const file of chosenFiles.slice(0, 20)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const name = file.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 200) || 'file';
        out.push(set.files.add({ name, mediaType: file.type || 'application/octet-stream', bytes }, appRef));
      }
      return out;
    },
  };
  session = createSession(app, {
    principal: person,
    controls: webControls,
    registry,
    confirm: createConfirm(root, { appName: data.definition.meta.name }),
    acceptFiles: (refs) => refs.every((r) => set.files.owns(r, appRef)),
  });
  root.app.replaceChildren();
  painted = mount(session, root, { files });
  await session.settled();
  setStatus(`${chosen.title} is running in this page.`);
  doc.body.setAttribute('data-ready', 'yes');
  session.subscribe((v) => doc.body.setAttribute('data-view', v.view ?? ''));
  doc.body.setAttribute('data-view', session.current().view ?? '');
  addEventListener('pagehide', () => {
    painted?.dispose();
    void session?.dispose();
    for (const u of urls.values()) URL.revokeObjectURL(u);
  });
}

main().catch((e: unknown) => {
  setStatus('Something went wrong.');
  hostMessage(`The playground could not run this example: ${clean(e instanceof Error ? e.message : String(e), 300)}`);
  doc.body.setAttribute('data-ready', 'failed');
});
