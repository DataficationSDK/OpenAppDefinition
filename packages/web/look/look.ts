/**
 * The look page: the real painter on hand-built trees, with no runtime, no
 * providers and no network. `?scene=<name>` picks a scene, `?mode=dark` or
 * `?mode=light` the colour mode (the system's otherwise), and
 * `?design=brand` a second design system, to see that an app's own design
 * still gets a coherent result.
 *
 * The `record` scene is drawn in the shell, and these show the frame's
 * states nobody reaches on purpose: `?state=loading` (before the app is
 * drawn), `offline` (the connection lost), `ended` with `&reason=<reason>`
 * (the session ended), `closed` (an app that did not open), `turned-off`
 * (something it needs is turned off); `?sections=many` gives it nine
 * sections, `?sections=groups` a navigation made from data (channels in a
 * group with counts of one to four digits and a long label, an empty
 * group, and sections left out, the chosen one far down the list), and
 * `?name=long` a name of sixty characters. `&folded=1` draws the sidebar
 * folded to its strip of icons, as a person left it.
 */
import { DEFAULT_DESIGN, createHostRoot, createShell, mount, resolveTokens } from '../src/index.ts';
import type { AppInfoSource, ControlRenderer, FileAccess, MountOptions, Tokens } from '../src/index.ts';
import type { DesignTokens, ResolvedDesign, ResolvedNavigation, Section } from '@openappdefinition/view';
import brand from '../../view/test/fixtures/brand.oaddesign.json' with { type: 'json' };
import { LookSession } from './session.ts';
import { SCENES } from './scenes.ts';

const params = new URLSearchParams(location.search);
const sceneName = params.get('scene') ?? 'workspace';
const modeParam = params.get('mode');
const useBrand = params.get('design') === 'brand';
const design = useBrand ? (brand as unknown) : DEFAULT_DESIGN;

const GROUPS = ['color', 'space', 'type', 'radius', 'motion'] as const;

/** The tokens of a mode, with tokens the design lacks taken from the default design's same mode, as the presenter does. */
function resolved(mode: string | null): ResolvedDesign {
  const fallback = resolveTokens(DEFAULT_DESIGN, mode ?? undefined).tokens;
  const own: Tokens = useBrand ? resolveTokens(design, mode ?? undefined).tokens : {};
  const tokens = {} as Record<string, Record<string, unknown>>;
  for (const g of GROUPS) tokens[g] = { ...(fallback[g] ?? {}), ...(own[g] ?? {}) };
  if (useBrand) delete tokens['color']!['broken'];
  return { id: useBrand ? 'com.example.brand' : 'org.openappdefinition.design.default', version: '1.0.0', mode, tokens: tokens as unknown as DesignTokens };
}

const stage = document.getElementById('stage') as HTMLElement;
const nav = document.getElementById('scenes') as HTMLElement;
for (const name of Object.keys(SCENES)) {
  const a = document.createElement('a');
  const q = new URLSearchParams(params);
  q.set('scene', name);
  a.href = `?${q.toString()}`;
  a.textContent = name;
  if (name === sceneName) a.setAttribute('aria-current', 'page');
  nav.append(a);
}

const scene = SCENES[sceneName];
if (scene === undefined) {
  stage.textContent = `There is no scene called ${sceneName}.`;
  document.body.dataset['ready'] = 'failed';
} else {
  const mode = modeParam === 'dark' || modeParam === 'light' ? modeParam : 'auto';
  // A scene with sections is drawn in the shell, as a person would see the app.
  const inShell = sceneName === 'record';
  const state = params.get('state');
  const many = params.get('sections') === 'many';
  const appName = params.get('name') === 'long' ? 'Northwind regional customer support desk and escalation queue' : 'Support desk';
  const MANY = ['Tickets', 'Overview', 'Customers', 'Escalations', 'Reports', 'Knowledge base', 'Macros', 'Teams', 'Settings'];
  const grouped = params.get('sections') === 'groups';
  const sceneOf = many
    ? (st: Parameters<typeof scene>[0]) => ({ ...scene(st), sections: MANY.map((label, i) => ({ key: label.toLowerCase().replace(/ /g, '-'), view: label.toLowerCase().replace(/ /g, '-'), label, count: null, icon: ['chat', 'star', 'users', 'warning', 'file', 'help', 'copy', 'user', 'settings'][i] ?? null, current: i === 0 })) })
    : grouped
      ? (st: Parameters<typeof scene>[0]) => ({ ...scene(st), ...groupedNavigation() })
      : scene;
  // The person's choice of a folded sidebar, as the host keeps it for this app on this device.
  try {
    if (params.get('folded') === '1') localStorage.setItem('oad.navigation.folded:com.example.look', '1');
    else localStorage.removeItem('oad.navigation.folded:com.example.look');
  } catch {
    // A page that may not store anything draws the sidebar open.
  }
  // The frame knows the app's sections before the app is drawn, as a host knows them from the definition.
  const frameSections = inShell && !grouped ? new LookSession(sceneOf, resolved, null).current().sections : null;
  const shell = inShell ? createShell(stage, { design, mode, app: { name: appName, icon: 'chat' }, appKey: 'com.example.look', ...(Array.isArray(frameSections) ? { sections: frameSections } : {}) }) : undefined;
  const root = shell?.root ?? createHostRoot(stage, { design, mode, label: 'App' });
  const session = new LookSession(sceneOf, resolved, root.mode === 'light' ? null : root.mode);
  // A renderer that always fails, to show how a control that cannot be drawn looks.
  const broken: ControlRenderer = () => {
    throw new Error('this renderer fails on purpose');
  };
  // Files a person chooses are only named here: nothing is read or kept.
  let fileCount = 0;
  const files: FileAccess = { url: () => undefined, add: async (chosen) => chosen.map((f) => ({ id: `look-file-${++fileCount}`, name: f.name, mediaType: f.type || 'application/octet-stream', size: f.size })) };
  const paint: MountOptions = { files, renderers: { 'com.example.look:broken': broken }, onRenderError: () => {}, locale: 'en-US', timeZone: 'Europe/Lisbon', currency: 'USD', assets: './', onSimplified: (parts) => (document.body.dataset['simplified'] = String(parts.length)) };
  // What App info shows for the hand-built scene: words written here, as a host would read them from the app.
  const info: AppInfoSource = {
    explanation: () => ({ id: 'com.example.look', version: '1.0.0', name: [{ type: 'text', text: 'Support desk' }], summary: [{ text: [{ type: 'text', text: 'Shows open support tickets and lets you search, assign and solve them.' }] }, { text: [{ type: 'text', text: 'Reads tickets from helpdesk.example.com once an hour while it is open.' }] }], sections: [] }),
    permissions: () => [
      { key: 'readTickets', name: 'readTickets', part: [], status: 'held', byUse: false, required: true, personal: false, answerable: true, allowedBy: { name: 'you', you: true }, allowedAt: '2026-11-20T09:00:00Z', request: { key: 'readTickets', name: 'readTickets', part: [], target: { capability: 'desk', contract: 'org.openappdefinition.core:http', scopes: [{ name: 'http.read', description: 'Read tickets from helpdesk.example.com', sensitivity: 'medium', consent: 'asked' }] }, reason: 'Shows the tickets.', required: true, askedOf: { id: 'pat', kind: 'person' }, personal: false, replaces: false, sensitivity: 'medium', traits: { background: false, egress: true }, code: false, rate: { count: 24, per: 'P1D' } } },
      { key: 'saveChart', name: 'saveChart', part: [], status: 'held', byUse: true, required: false, personal: true, answerable: true },
    ],
    setPermission: async () => ({ ok: true }),
    activity: () => ({
      records: [
        { id: 'l1', at: '2026-11-20T09:42:00Z', app: null, kind: 'operation', data: { capability: 'helpdesk', operation: 'list', phase: 'result' }, outcome: 'ok' },
        { id: 'l2', at: '2026-11-20T10:40:00Z', app: null, kind: 'action', principal: { id: 'pat', kind: 'person' }, data: { action: 'assignToMe', phase: 'result' }, outcome: 'ok' },
      ],
      next: null,
    }),
  };
  if (shell !== undefined) {
    if (state === 'closed') shell.showClosed(`“${appName}” did not open: a capability it needs is not available on this computer.`);
    else if (state === 'turned-off') shell.showTurnedOff([{ key: 'readTickets', title: 'Read tickets from helpdesk.example.com' }], () => {});
    else if (state !== 'loading') shell.connect(session, Object.assign(info, { you: 'pat' }), paint);
    if (state === 'offline') shell.setConnection(false);
    if (state === 'ended') shell.showEnded(params.get('reason'));
  }
  const mounted = shell === undefined ? mount(session, root, paint) : undefined;
  (window as unknown as { __look: unknown }).__look = { session, mounted, root, shell };
  document.body.dataset['ready'] = 'yes';
}

/** A navigation made from data: Activity, forty channels in a group, an empty group, two people, Archived, and four left out. */
function groupedNavigation(): { sections: Section[]; navigation: ResolvedNavigation } {
  const counts = [3, 0, 12, 0, 1, 120, 0, 7, 0, 0, 1500, 0];
  const channels = Array.from({ length: 40 }, (_, i): Section => ({ key: `@1.0[c${i + 1}]`, view: 'channel', label: i === 2 ? 'Design reviews and long discussions about naming things' : `team-${String(i + 1).padStart(2, '0')}`, icon: null, count: counts[i % counts.length] ?? null, current: i === 33 }));
  const sections: Section[] = [
    { key: 'activity', view: 'activity', label: 'Activity', icon: 'notification', count: null, current: false },
    ...channels,
    { key: 'newChannel', view: 'newChannel', label: 'New channel', icon: 'add', count: null, current: false },
    { key: '@3.0[p1]', view: 'channel', label: 'Aisha', icon: null, count: 2, current: false },
    { key: '@3.0[p2]', view: 'channel', label: 'Dmitri', icon: null, count: null, current: false },
    { key: 'archived', view: 'archived', label: 'Archived', icon: 'file', count: null, current: false },
  ];
  const at = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i);
  return {
    sections,
    navigation: {
      items: [
        { kind: 'section', sections: [0], leftOut: 0 },
        { kind: 'group', heading: 'Channels', items: [{ kind: 'section', sections: at(1, 40), leftOut: 4 }, { kind: 'section', sections: [41], leftOut: 0 }] },
        { kind: 'group', heading: 'Pinned', items: [] },
        { kind: 'group', heading: 'Direct messages', items: [{ kind: 'section', sections: [42, 43], leftOut: 0 }] },
        { kind: 'section', sections: [44], leftOut: 0 },
      ],
      leftOut: 4,
    },
  };
}
