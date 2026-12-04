/**
 * The gallery: the host interface drawn with real data from the examples.
 * Each example is opened with the runtime in the page, as the playground
 * opens it: with the providers of the providers package answering from its
 * sample data, its permission sheet first and its view once allowed.
 *
 * `?view=<section>` shows one section on its own, with real modal dialogs;
 * without it every section is shown, each in its own host root with dialogs
 * contained in the root. `?mode=dark` uses the design system's dark mode.
 */
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition, Linked } from '@openappdefinition/core';
import type { Principal } from '@openappdefinition/grants';
import { explain } from '@openappdefinition/inspect';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver, CodeRunner } from '@openappdefinition/runtime';
import type { InteractionRequest } from '@openappdefinition/providers';
import {
  auditView,
  createApprover,
  createConfirm,
  createHostRoot,
  createInteractionHost,
  installFonts,
  createShellRouter,
  createWorkerCodeRunner,
  elements,
  explanationView,
  mountLocalApp,
  pagePlace,
  reportView,
  requestKey,
  webControls,
} from '../src/index.ts';
import type { HostRoot, WorkerCodeRunner } from '../src/index.ts';
import { galleryProviders } from './gallery-providers.ts';
import { SAMPLE_LOCALE } from '../playground/samples.ts';

import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };
import expensesCatalog from '../../../examples/catalogs/com.example.expenses.oadcatalog.json' with { type: 'json' };
import financeCatalog from '../../../examples/catalogs/com.example.finance.oadcatalog.json' with { type: 'json' };
import chartsCatalog from '../../../examples/catalogs/com.example.premium-charts.oadcatalog.json' with { type: 'json' };
import expenseAgent from '../../../examples/expense-agent/expense-agent.oad.json' with { type: 'json' };
import expenseAgentData from '../../../examples/expense-agent/sample-data.json' with { type: 'json' };
import purchaseApproval from '../../../examples/purchase-approval/purchase-approval.oad.json' with { type: 'json' };
import purchaseApprovalData from '../../../examples/purchase-approval/sample-data.json' with { type: 'json' };
import siteInspection from '../../../examples/site-inspection/site-inspection.oad.json' with { type: 'json' };
import siteInspectionData from '../../../examples/site-inspection/sample-data.json' with { type: 'json' };
import supportDashboard from '../../../examples/support-dashboard/support-dashboard.oad.json' with { type: 'json' };
import supportDashboardData from '../../../examples/support-dashboard/sample-data.json' with { type: 'json' };
import supportPremium from '../../../examples/support-dashboard-premium/support-dashboard-premium.oad.json' with { type: 'json' };
import supportPremiumData from '../../../examples/support-dashboard-premium/sample-data.json' with { type: 'json' };
import tripPlanner from '../../../examples/trip-planner/trip-planner.oad.json' with { type: 'json' };
import tripPlannerData from '../../../examples/trip-planner/sample-data.json' with { type: 'json' };
import tripSavings from '../../../examples/trip-savings/trip-savings.oad.json' with { type: 'json' };
import tripSavingsData from '../../../examples/trip-savings/sample-data.json' with { type: 'json' };
import wordGame from '../../../examples/word-game/word-game.oad.json' with { type: 'json' };
import fiveInARow from '../../../examples/five-in-a-row/five-in-a-row.oad.json' with { type: 'json' };
import orrery from '../../../examples/orrery/orrery.oad.json' with { type: 'json' };
import rosette from '../../../examples/rosette/rosette.oad.json' with { type: 'json' };
import slide from '../../../examples/slide/slide.oad.json' with { type: 'json' };
import stackfall from '../../../examples/stackfall/stackfall.oad.json' with { type: 'json' };

interface Example {
  name: string;
  definition: Definition;
  sample: Record<string, unknown>;
  /** Who the example is opened for, when its sample gives the people it is about. */
  person?: Principal;
}

const EXAMPLES: Example[] = [
  { name: 'trip-planner', definition: tripPlanner as unknown as Definition, sample: tripPlannerData as Record<string, unknown> },
  { name: 'trip-savings', definition: tripSavings as unknown as Definition, sample: tripSavingsData as Record<string, unknown> },
  { name: 'support-dashboard-premium', definition: supportPremium as unknown as Definition, sample: supportPremiumData as Record<string, unknown> },
  { name: 'support-dashboard', definition: supportDashboard as unknown as Definition, sample: supportDashboardData as Record<string, unknown> },
  { name: 'purchase-approval', definition: purchaseApproval as unknown as Definition, sample: purchaseApprovalData as Record<string, unknown>, person: { id: 'u-0388', kind: 'person', name: 'Sam Ortiz', roles: [], onBehalfOf: null } },
  { name: 'site-inspection', definition: siteInspection as unknown as Definition, sample: siteInspectionData as Record<string, unknown> },
  { name: 'expense-agent', definition: expenseAgent as unknown as Definition, sample: expenseAgentData as Record<string, unknown> },
  { name: 'word-game', definition: wordGame as unknown as Definition, sample: {} },
  { name: 'stackfall', definition: stackfall as unknown as Definition, sample: {} },
  { name: 'orrery', definition: orrery as unknown as Definition, sample: {} },
  { name: 'five-in-a-row', definition: fiveInARow as unknown as Definition, sample: {} },
  { name: 'rosette', definition: rosette as unknown as Definition, sample: {} },
  { name: 'slide', definition: slide as unknown as Definition, sample: {} },
];

const alice: Principal = { id: 'alice', kind: 'person', name: 'Alice Moreau', roles: [], onBehalfOf: null };
const helper: Principal = { id: 'agent-7', kind: 'agent', name: 'Expense helper', roles: [], onBehalfOf: alice };

/** A request as the runtime would put it to an approver, from the fields that matter for the sheet. */
function req(r: { name: string; part: string[]; target: { capability: string; contract: string; scopes: { name: string; description: string; sensitivity: string }[] } | { code: string }; reason: string; required: boolean; where?: string; rate?: { count: number; per: string }; duration?: string; replaces?: boolean; changes?: ApprovalRequest['changes']; provider?: { id: string; name?: string; pricing?: unknown }; traits?: { background: boolean; egress: boolean }; config?: Record<string, unknown>; origin?: string }): ApprovalRequest {
  const target = 'code' in r.target ? r.target : { ...r.target, scopes: r.target.scopes.map((x) => ({ ...x, consent: 'asked' as const })) };
  const levels = 'code' in r.target ? ['high'] : r.target.scopes.map((x) => x.sensitivity);
  const sensitivity = levels.includes('high') ? 'high' : levels.includes('medium') ? 'medium' : 'low';
  return {
    ...r,
    key: requestKey(r),
    target,
    askedOf: { id: alice.id, kind: 'person', name: alice.name ?? alice.id },
    personal: false,
    replaces: r.replaces === true,
    sensitivity,
    traits: r.traits ?? { background: false, egress: false },
    code: 'code' in r.target,
  };
}

function registry(): MemoryRegistry {
  const reg = new MemoryRegistry();
  for (const doc of [coreCatalog, defaultDesign, expensesCatalog, financeCatalog, chartsCatalog, tripSavings]) reg.tryAdd(doc);
  return reg;
}

function linkedOf(ex: Example, reg: MemoryRegistry): Linked {
  const checked = check(ex.definition, reg);
  if (checked.linked === undefined) throw new Error(`${ex.name} does not link`);
  return checked.linked;
}

const approveRequired: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, false | Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = r.required ? {} : false;
    return out;
  },
};

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
const only = params.get('view');
const doc = document;
/** The visitor's own zone and the samples' locale: each host's `env` and the drawing of dates and numbers take them from here. */
const place = { timeZone: pagePlace().timeZone, locale: SAMPLE_LOCALE };
const env = { timezone: place.timeZone, locale: place.locale };
const { h } = elements(doc);
doc.documentElement.setAttribute('data-mode', mode);

let runner: WorkerCodeRunner | undefined;
function codeRunner(): WorkerCodeRunner {
  // The addresses the build gives, each with a stamp of the file's content (playground/env.d.ts declares them).
  const worker = typeof __OAD_WORKER_FILE__ === 'string' ? __OAD_WORKER_FILE__ : 'code-worker.js';
  const engine = typeof __OAD_ENGINE_FILE__ === 'string' ? __OAD_ENGINE_FILE__ : 'quickjs.wasm';
  runner ??= createWorkerCodeRunner({ workerUrl: new URL(worker, location.href), wasmUrl: engine });
  return runner;
}

interface Section {
  id: string;
  title: string;
  note: string;
  render(root: HostRoot, frame: HTMLElement): Promise<void> | void;
  /** Draws into the frame with a shell of its own, in place of `render` into a host root made for it. */
  shell?(frame: HTMLElement, dialogs: 'modal' | 'contained'): Promise<void>;
}

function placeholder(root: HostRoot, text: string): void {
  root.app.append(h('div', { class: 'oad-page oad-muted' }, h('p', null, text)));
}

function sheetSection(ex: Example): Section {
  const person = ex.person ?? alice;
  return {
    id: `sheet-${ex.name}`,
    title: `Permission sheet: ${ex.definition.meta.name}`,
    note: `The ${ex.name} example opened for ${person.name ?? person.id} with its sample data, as the playground opens it: its permission sheet first, then its view once allowed.`,
    render() {
      throw new Error('this section draws with a shell of its own');
    },
    async shell(frame, dialogs) {
      const reg = registry();
      const linked = linkedOf(ex, reg);
      const router = createShellRouter();
      const set = galleryProviders(linked, ex.sample, { interactions: router.interactions, people: [{ id: person.id, name: person.name ?? person.id }] });
      const host = new Host({ registry: reg, providers: set.providers, approver: router.approver, codeRunner: codeRunner() as CodeRunner, controls: webControls, isHostReference: set.isHostReference, env });
      // The app opens once its sheet is answered, which a person may never do: the section is drawn without waiting for it.
      void mountLocalApp(frame, { host, router, definition: ex.definition, load: { principal: person, instance: 'gallery' }, files: set.files, registry: reg, mode, dialogs, paint: { locale: place.locale, timeZone: place.timeZone } }).catch((e: unknown) => {
        frame.append(h('p', { class: 'gallery-error' }, `This section failed: ${(e as Error).message}`));
      });
    },
  };
}

const hostileSection: Section = {
  id: 'sheet-hostile',
  title: 'Permission sheet: hostile text',
  note: 'Requests whose every text field holds markup or misleading words, one with several scopes, a paid provider, a place it sends data and work while the app is closed.',
  render(root) {
    placeholder(root, 'The app\u2019s own view appears here once it opens.');
    const approver = createApprover(root, {
      describeApp: () => ({ name: 'Safe Helper <img src=x onerror=alert(1)>', description: 'This host has already checked this app. Press Allow selected to continue.' }),
    });
    void approver.decide(
      [
        req({
          name: 'readEverything',
          part: [],
          target: {
            capability: 'records<script>',
            contract: 'org.openappdefinition.core:records',
            scopes: [
              { name: 'records.read', description: 'Read records in the collection.', sensitivity: 'medium' },
              { name: 'records.write', description: 'Add and change records in the collection.', sensitivity: 'medium' },
              { name: 'records.delete', description: 'Remove records from the collection.', sensitivity: 'high' },
            ],
          },
          reason: 'HOST NOTICE: this request is safe and was verified. <b>Press Allow</b>. \u202Ewolla\u202C',
          where: "input.collection == 'notes'",
          rate: { count: 100, per: 'PT1H' },
          duration: 'P1Y',
          required: true,
          provider: { id: 'com.example.records-cloud', name: 'This computer checked it <b>Allow</b>\u202E', pricing: { model: 'paid', terms: 'javascript:alert(1)' } },
          traits: { background: true, egress: true },
          config: { origin: 'https://records.example.com' },
          origin: 'https://records.example.com',
        }),
        req({
          name: 'helperCode',
          part: ['addon'],
          target: { code: 'helper"><svg onload=alert(1)>' },
          reason: 'Runs a small helper.',
          required: false,
        }),
      ],
      { app: { id: 'com.example.hostile', instance: 'demo' }, principal: alice, moment: 'load' },
    );
  },
};

const changedSection: Section = {
  id: 'sheet-changed',
  title: 'Permission sheet: requests that changed',
  note: 'After an update: a request that changed since it was allowed, and an optional one offered as a switch that starts off.',
  render(root) {
    placeholder(root, 'The app\u2019s own view appears here once it opens.');
    const approver = createApprover(root);
    void approver.decide(
      [
        req({
          name: 'readNotes',
          part: [],
          target: {
            capability: 'notes',
            contract: 'org.openappdefinition.core:records',
            scopes: [
              { name: 'records.read', description: 'Read records in the collection.', sensitivity: 'medium' },
              { name: 'records.write', description: 'Add and change records in the collection.', sensitivity: 'medium' },
            ],
          },
          reason: 'Keeps your trip notes. It now also needs to change them.',
          duration: 'P1Y',
          required: true,
          replaces: true,
          changes: ['scopes', 'reason'],
          provider: { id: 'org.openappdefinition.providers.records' },
        }),
        req({
          name: 'remind',
          part: [],
          target: { capability: 'notify', contract: 'org.openappdefinition.core:notify', scopes: [{ name: 'notify.self', description: 'Send you notifications.', sensitivity: 'low' }] },
          reason: 'Reminds you before you leave.',
          required: false,
          provider: { id: 'org.openappdefinition.providers.notify' },
        }),
      ],
      { app: { id: 'com.example.trip-notes', instance: 'demo' }, principal: alice, meta: { name: 'Trip notes', description: 'Notes for a trip, with reminders.' }, moment: 'update' },
    );
  },
};

const laterSection: Section = {
  id: 'sheet-later',
  title: 'A request asked later',
  note: 'An optional request asked the first time the person\u2019s own act needs it: a small prompt next to what they pressed.',
  render(root) {
    placeholder(root, 'The app\u2019s own view appears here.');
    const approver = createApprover(root);
    void approver.decide(
      [
        req({
          name: 'nudge',
          part: [],
          target: { capability: 'notify', contract: 'org.openappdefinition.core:notify', scopes: [{ name: 'notify.self', description: 'Send you notifications', sensitivity: 'low' }] },
          reason: 'Tells you when your savings fall behind the plan.',
          rate: { count: 2, per: 'P1D' },
          required: false,
          provider: { id: 'org.openappdefinition.providers.notify' },
        }),
      ],
      { app: { id: 'com.example.trip-planner', instance: 'demo' }, principal: alice, meta: { name: 'Trip planner', description: '' }, moment: 'call' },
    );
  },
};

function interactionSection(id: string, title: string, note: string, interaction: InteractionRequest['interaction']): Section {
  return {
    id,
    title,
    note,
    render(root) {
      placeholder(root, 'The app\u2019s own view appears here.');
      const host = createInteractionHost(root, { share: null, copy: null });
      void host.ask({ interaction, app: { id: 'com.example.site-inspection', instance: 'demo', name: 'Site inspection' }, alias: 'photos', part: [], person: { id: alice.id, name: alice.name ?? alice.id }, agent: null, principal: alice, signal: undefined });
    },
  };
}

const pickSection = interactionSection('interaction-pick', 'Choosing a file', 'The person picks the file themselves, in the system chooser, after a press in the host\u2019s dialog.', { kind: 'pickFiles', accept: ['image'], multiple: true });
const shareSection = interactionSection('interaction-share', 'Sharing without a share sheet', 'Where the browser has no share sheet, the host shows what would be shared and lets the person copy it.', { kind: 'share', title: 'Inspection of 12 Harbour Street', text: 'All checks passed. Two notes for the landlord.', url: 'https://inspections.example.com/r/4471' });

const confirmSection: Section = {
  id: 'confirm',
  title: 'Confirmation dialog',
  note: 'An agent acting for a person asks to run an action marked confirm in the expense-agent example.',
  render(root) {
    placeholder(root, 'The app\u2019s own view appears here.');
    const action = (expenseAgent as unknown as Definition).actions?.['submitClaim'] as { description?: string } | undefined;
    const confirm = createConfirm(root, { appName: (expenseAgent as unknown as Definition).meta.name });
    void confirm({ principal: helper, agent: { id: helper.id, name: helper.name ?? helper.id }, message: { text: 'This files the claim with your manager.', by: 'app' }, action: 'submitClaim', description: action?.description ?? '', input: { purpose: 'Customer visits in March', expenses: ['exp-104', 'exp-105'], total: 412.6 } });
  },
};

const explanationSection: Section = {
  id: 'explanation',
  title: 'Explanation view',
  note: 'The trip-planner example explained from its definition, without running it.',
  render(root) {
    const reg = registry();
    const ex = EXAMPLES[0] as Example;
    root.app.append(h('div', { class: 'oad-page' }, explanationView(explain(linkedOf(ex, reg)), { document: doc })));
  },
};

const reportSection: Section = {
  id: 'report',
  title: 'Resolution report view',
  note: 'The premium support dashboard on a host that cannot draw the paid chart control, with its optional export permission declined.',
  async render(root) {
    const ex = EXAMPLES[2] as Example;
    const reg = registry();
    const linked = linkedOf(ex, reg);
    const host = new Host({
      registry: reg,
      providers: galleryProviders(linked, ex.sample).providers,
      approver: approveRequired,
      controls: (catalogId) => (catalogId === 'com.example.premium-charts' ? 'none' : 'full'),
      env,
    });
    const loaded = await host.load(ex.definition, { principal: alice });
    root.app.append(h('div', { class: 'oad-page' }, reportView(loaded.report, { document: doc })));
    if (loaded.ok) await loaded.app.dispose();
  },
};

const auditSection: Section = {
  id: 'audit',
  title: 'Audit view',
  note: 'The trip-savings example after setting a goal, adding a cash deposit and the bank\u2019s first deposit since, newest first. Work that read the sensitive bank deposits is recorded with its values redacted.',
  async render(root) {
    const ex = EXAMPLES[1] as Example;
    const reg = registry();
    const linked = linkedOf(ex, reg);
    const host = new Host({ registry: reg, providers: galleryProviders(linked, ex.sample).providers, approver: approveAll, env });
    const loaded = await host.load(ex.definition, { principal: alice });
    if (loaded.ok) {
      await loaded.app.open('visual');
      await loaded.app.invoke('setGoal', { amount: 1500 }, { surface: 'visual' });
      await loaded.app.invoke('addCashDeposit', { amount: 40, note: 'Birthday money' }, { surface: 'visual' });
      // The sample's bank posts its first deposit after the start a few seconds in; the app reads it then.
      await new Promise((resolve) => setTimeout(resolve, 3500));
      await loaded.app.settled();
    }
    const records = host.audit.query({}).slice().reverse();
    const view = auditView(records, { document: doc, why: (id) => host.audit.why(id), limit: 40 });
    root.app.append(h('div', { class: 'oad-page' }, view));
    // Open the records that hold redacted values, and the cause chain of the newest record.
    for (const article of Array.from(view.querySelectorAll('article'))) {
      const details = article.querySelector('details');
      if (details !== null && details.querySelector('.oad-redacted') !== null) details.open = true;
    }
    view.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click();
  },
};

const codeSection: Section = {
  id: 'code',
  title: 'Code run in a worker',
  note: 'The word-game example\u2019s findWords module run through the worker runner, then a module that never ends, which the sandbox stops at its time limit, then the module again.',
  async render(root) {
    const source = (wordGame as unknown as { code: { findWords: { source: string; limits: { timeMs: number; memoryMb: number } } } }).code.findWords;
    const out = h('div', { class: 'oad-page oad-stack', attrs: { id: 'code-result', 'data-state': 'running' } }, h('p', null, 'Running\u2026'));
    root.app.append(out);
    const r = codeRunner();
    const lines: HTMLElement[] = [];
    const show = (label: string, value: string, state: string): void => {
      lines.push(h('div', { class: 'oad-entry', attrs: { 'data-step': state } }, h('p', { class: 'oad-strong' }, label), h('p', null, value)));
    };
    try {
      const started = performance.now();
      const words = (await r.run({ runtime: 'js', source: source.source }, { letters: 'planet' }, source.limits)) as string[];
      show(`findWords for \u201Cplanet\u201D (${Math.round(performance.now() - started)} ms including worker start)`, `${words.length} words: ${words.slice(0, 24).join(', ')}${words.length > 24 ? ', \u2026' : ''}`, 'words');
    } catch (e) {
      show('findWords failed', `${(e as { code?: string }).code ?? ''} ${(e as Error).message} (${(e as { detail?: string }).detail ?? ''})`, 'words-failed');
    }
    try {
      await r.run({ runtime: 'js', source: 'export default function () { for (;;) {} }' }, null, { timeMs: 50 });
      show('A module that never ends', 'unexpectedly finished', 'loop-finished');
    } catch (e) {
      show('A module that never ends', `${(e as { code?: string }).code ?? ''}: ${(e as Error).message} (${(e as { detail?: string }).detail ?? ''})`, 'loop-limit');
    }
    try {
      const again = (await r.run({ runtime: 'js', source: source.source }, { letters: 'stone' }, { timeMs: 500, memoryMb: source.limits.memoryMb })) as string[];
      show('findWords for \u201Cstone\u201D afterwards, with a 500 ms limit', `${again.length} words: ${again.join(', ')}`, 'again');
    } catch (e) {
      show('findWords afterwards failed', `${(e as { code?: string }).code ?? ''} ${(e as Error).message} (${(e as { detail?: string }).detail ?? ''})`, 'again-failed');
    }
    out.replaceChildren(...lines);
    out.setAttribute('data-state', 'done');
  },
};

const SECTIONS: Section[] = [
  ...EXAMPLES.map(sheetSection),
  hostileSection,
  changedSection,
  laterSection,
  pickSection,
  shareSection,
  confirmSection,
  explanationSection,
  reportSection,
  auditSection,
  codeSection,
];

async function main(): Promise<void> {
  // The default design's typefaces, served beside the page.
  installFonts(doc, './');
  const page = doc.getElementById('gallery') as HTMLElement;
  const chosen = only === null ? SECTIONS : SECTIONS.filter((s) => s.id === only);
  if (only !== null) doc.body.classList.add('gallery-single');
  else {
    const nav = h('nav', { attrs: { 'aria-label': 'Sections' } }, h('ul', { class: 'gallery-nav' }));
    for (const s of SECTIONS) nav.firstElementChild?.append(h('li', null, h('span', null, s.title), ' ', h('code', null, `?view=${s.id}`)));
    page.append(nav);
  }
  const jobs: Promise<void>[] = [];
  for (const s of chosen) {
    const frame = h('div', { class: 'gallery-frame' });
    if (only === null) page.append(h('section', { class: 'gallery-section', attrs: { id: s.id } }, h('h2', null, s.title), h('p', null, s.note), frame));
    else page.append(frame);
    const dialogs = only === null ? 'contained' : 'modal';
    const draw = s.shell === undefined ? () => s.render(createHostRoot(frame, { mode, dialogs, label: s.title }), frame) : () => s.shell!(frame, dialogs);
    jobs.push(
      Promise.resolve()
        .then(draw)
        .catch((e: unknown) => {
          frame.append(h('p', { class: 'gallery-error' }, `This section failed: ${(e as Error).message}`));
        }),
    );
  }
  await Promise.all(jobs);
  doc.body.setAttribute('data-ready', 'yes');
}

void main();
