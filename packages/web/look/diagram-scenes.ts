/**
 * Scenes of the diagram control for the look page: the architecture of this
 * project in bands, a flow without groups, a flow with a loop, each kind of
 * box, long words, the largest diagram drawn, and what is shown when a
 * diagram is empty or holds more than it draws.
 */
import type { Json, ViewNode } from '@openappdefinition/view';
import { n } from './session.ts';
import type { Scene, SceneState } from './session.ts';

type Rec = Record<string, Json>;

const ARCH_GROUPS: Rec[] = [{ id: 'users', label: 'Users' }, { id: 'surfaces', label: 'Surfaces' }, { id: 'host', label: 'Host' }, { id: 'runtime', label: 'Runtime' }, { id: 'app', label: 'What an app is made from' }, { id: 'providers', label: 'Providers' }, { id: 'outside', label: 'Outside world' }];

const ARCH_BOXES: Rec[] = [
  { id: 'agent', label: 'Agent', detail: 'over MCP', group: 'users' }, { id: 'person', label: 'Person', detail: 'in a browser', group: 'users', kind: 'person' }, { id: 'model', label: 'Model', detail: 'in a chat', group: 'users' },
  { id: 'mcp', label: 'Agent endpoint', detail: 'mcp', group: 'surfaces' }, { id: 'web', label: 'Page', detail: 'web', group: 'surfaces' }, { id: 'authoring', label: 'Authoring tools', detail: 'authoring', group: 'surfaces' }, { id: 'cli', label: 'oad command', detail: 'cli', group: 'surfaces' },
  { id: 'host', label: 'Host', detail: 'host', group: 'host' },
  { id: 'expr', label: 'Expressions', detail: 'expr', group: 'runtime' }, { id: 'runtime', label: 'Runtime', detail: 'runtime', group: 'runtime' }, { id: 'view', label: 'Presenter', detail: 'view', group: 'runtime' }, { id: 'sandbox', label: 'Sandbox', detail: 'sandbox', group: 'runtime' }, { id: 'grants', label: 'Permissions', detail: 'grants', group: 'runtime' }, { id: 'gate', label: 'The gate', detail: 'runtime', group: 'runtime' },
  { id: 'catalogs', label: 'Catalogs', detail: 'core catalog', group: 'app' }, { id: 'definition', label: 'Definition', detail: 'JSON document', group: 'app' }, { id: 'design', label: 'Design', detail: 'design system', group: 'app' }, { id: 'schema', label: 'Schemas', detail: 'schema', group: 'app' }, { id: 'core', label: 'Checks', detail: 'core', group: 'app' }, { id: 'inspect', label: 'Explainer', detail: 'inspect', group: 'app' },
  { id: 'providers', label: 'Providers', detail: 'providers', group: 'providers' },
  { id: 'http', label: 'http', group: 'outside', kind: 'outside' }, { id: 'records', label: 'records', group: 'outside', kind: 'outside' }, { id: 'files', label: 'files', group: 'outside', kind: 'outside' }, { id: 'notify', label: 'notify', group: 'outside', kind: 'outside' }, { id: 'scheduler', label: 'scheduler', group: 'outside', kind: 'outside' }, { id: 'directory', label: 'directory', group: 'outside', kind: 'outside' }, { id: 'location', label: 'location', group: 'outside', kind: 'outside' }, { id: 'media', label: 'media', group: 'outside', kind: 'outside' }, { id: 'share', label: 'share', group: 'outside', kind: 'outside' }, { id: 'clipboard', label: 'clipboard', group: 'outside', kind: 'outside' },
];

const ARCH_CONNECTIONS: Rec[] = [
  { id: 'agentMcp', from: 'agent', to: 'mcp', label: 'tool calls' },
  { id: 'personWeb', from: 'person', to: 'web', label: 'sees, presses', arrows: 'both' },
  { id: 'modelAuthoring', from: 'model', to: 'authoring', label: 'tool calls' },
  { id: 'cliAuthoring', from: 'cli', to: 'authoring' },
  { id: 'authoringWeb', from: 'authoring', to: 'web' },
  { id: 'webHost', from: 'web', to: 'host', label: 'view session', arrows: 'both' },
  { id: 'authoringHost', from: 'authoring', to: 'host', label: 'runs apps' },
  { id: 'cliHost', from: 'cli', to: 'host', label: 'oad run' },
  { id: 'mcpRuntime', from: 'mcp', to: 'runtime', label: 'invoke, read' },
  { id: 'hostMcp', from: 'host', to: 'mcp' },
  { id: 'hostRuntime', from: 'host', to: 'runtime', label: 'loads, runs' },
  { id: 'hostView', from: 'host', to: 'view', label: 'views', arrows: 'both' },
  { id: 'runtimeExpr', from: 'runtime', to: 'expr' },
  { id: 'viewRuntime', from: 'view', to: 'runtime', arrows: 'both' },
  { id: 'runtimeSandbox', from: 'runtime', to: 'sandbox', label: 'code' },
  { id: 'runtimeGate', from: 'runtime', to: 'gate', label: 'effects' },
  { id: 'runtimeDefinition', from: 'runtime', to: 'definition', label: 'loads' },
  { id: 'gateGrants', from: 'gate', to: 'grants' },
  { id: 'gateProviders', from: 'gate', to: 'providers', label: 'operations' },
  { id: 'definitionCatalogs', from: 'definition', to: 'catalogs' },
  { id: 'definitionDesign', from: 'definition', to: 'design' },
  { id: 'coreDefinition', from: 'core', to: 'definition', label: 'links, checks' },
  { id: 'coreSchema', from: 'core', to: 'schema' },
  { id: 'inspectCore', from: 'inspect', to: 'core' },
  { id: 'providersHttp', from: 'providers', to: 'http' },
  { id: 'providersRecords', from: 'providers', to: 'records' },
  { id: 'providersFiles', from: 'providers', to: 'files' },
  { id: 'providersNotify', from: 'providers', to: 'notify' },
  { id: 'providersScheduler', from: 'providers', to: 'scheduler' },
  { id: 'providersDirectory', from: 'providers', to: 'directory' },
  { id: 'providersLocation', from: 'providers', to: 'location' },
  { id: 'providersMedia', from: 'providers', to: 'media' },
  { id: 'providersShare', from: 'providers', to: 'share' },
  { id: 'providersClipboard', from: 'providers', to: 'clipboard' },
];

/** The steps of one story through the architecture, each the parts and connections it lights. */
export const ARCH_STORY: string[][] = [
  ['person', 'web', 'personWeb'],
  ['web', 'host', 'webHost'],
  ['host', 'view', 'runtime', 'hostView', 'viewRuntime'],
  ['runtime'],
  ['runtime', 'gate', 'runtimeGate'],
  ['gate', 'grants', 'gateGrants'],
  ['gate', 'providers', 'http', 'gateProviders', 'providersHttp'],
];

function diagramNode(state: SceneState, key: string, props: Rec): ViewNode {
  const selected = state.get<string | null>(key, 'selected', null);
  return n('diagram', { connections: [], highlight: [], ...props, selected }, { key, events: ['select'], handled: ['select'], accessibility: { role: 'figure', alternateRoles: ['img'], label: typeof props['label'] === 'string' ? props['label'] : null, keyboard: [] } });
}

const page = (title: string, children: ViewNode[]): ReturnType<Scene> => ({ title, root: n('stack', { gap: 'large' }, { key: '/d', children }), tables: [] });

export const diagram: Scene = (state) =>
  page('How the parts fit together', [diagramNode(state, '/d/arch', { label: 'The reference implementation', groups: ARCH_GROUPS, boxes: ARCH_BOXES, connections: ARCH_CONNECTIONS })]);

export const diagramStory: Scene = (state) =>
  page('A person saves to a web service', [diagramNode(state, '/d/story', { label: 'Step 5 of 10: the runtime sends the effect through the gate', summary: 'The runtime and the gate are lit, with the connection between them.', groups: ARCH_GROUPS, boxes: ARCH_BOXES, connections: ARCH_CONNECTIONS, highlight: ARCH_STORY[4]! })]);

export const diagramFlow: Scene = (state) =>
  page('Placing an order', [
    diagramNode(state, '/d/flow', {
      label: 'How an order is placed',
      boxes: [
        { id: 'buyer', label: 'Buyer', detail: 'on a phone or a laptop', kind: 'person' },
        { id: 'shop', label: 'Web shop', detail: 'Next.js' },
        { id: 'api', label: 'Orders API', detail: 'Node.js' },
        { id: 'pay', label: 'Card payments', detail: 'payment provider', kind: 'outside' },
        { id: 'db', label: 'Orders', detail: 'PostgreSQL', kind: 'store' },
        { id: 'queue', label: 'Order events', detail: 'queue', kind: 'store' },
        { id: 'stock', label: 'Stock service' },
        { id: 'mail', label: 'Mailer', detail: 'sends receipts' },
        { id: 'smtp', label: 'Email provider', kind: 'outside' },
      ],
      connections: [
        { from: 'buyer', to: 'shop', label: 'browses, buys' },
        { from: 'shop', to: 'api', label: 'REST' },
        { from: 'api', to: 'pay', label: 'charges the card' },
        { from: 'api', to: 'db', label: 'saves' },
        { from: 'api', to: 'queue', label: 'order placed', style: 'dashed' },
        { from: 'queue', to: 'stock', style: 'dashed' },
        { from: 'queue', to: 'mail', style: 'dashed' },
        { from: 'mail', to: 'smtp' },
        { from: 'stock', to: 'db', label: 'reserves items' },
      ],
    }),
  ]);

export const diagramCycle: Scene = (state) =>
  page('A support ticket', [
    diagramNode(state, '/d/cycle', {
      label: 'What happens to a support ticket',
      boxes: [
        { id: 'new', label: 'New' },
        { id: 'triage', label: 'Triage', detail: 'a person reads it' },
        { id: 'work', label: 'In progress' },
        { id: 'wait', label: 'Waiting on the customer' },
        { id: 'solved', label: 'Solved' },
        { id: 'closed', label: 'Closed', detail: 'after 7 days' },
      ],
      connections: [
        { from: 'new', to: 'triage' },
        { from: 'triage', to: 'work', label: 'assigned' },
        { from: 'work', to: 'wait', label: 'asks a question' },
        { from: 'wait', to: 'work', label: 'customer answers' },
        { from: 'work', to: 'solved' },
        { from: 'solved', to: 'closed' },
        { from: 'solved', to: 'triage', label: 'reopened', style: 'dashed' },
      ],
    }),
  ]);

export const diagramKinds: Scene = (state) =>
  page('Kinds of boxes', [
    diagramNode(state, '/d/kinds', {
      label: 'Each kind of box',
      groups: [{ id: 'people', label: 'People' }, { id: 'system', label: 'The system' }, { id: 'others', label: 'Other systems' }],
      boxes: [
        { id: 'customer', label: 'Customer', detail: 'kind person', group: 'people', kind: 'person' },
        { id: 'staff', label: 'Support staff', detail: 'kind person', group: 'people', kind: 'person' },
        { id: 'app', label: 'Help centre', detail: 'kind box', group: 'system' },
        { id: 'tickets', label: 'Tickets', detail: 'kind store', group: 'system', kind: 'store' },
        { id: 'sso', label: 'Single sign-on', detail: 'kind outside', group: 'others', kind: 'outside' },
        { id: 'crm', label: 'Customer records', detail: 'kind outside', group: 'others', kind: 'outside' },
      ],
      connections: [
        { from: 'customer', to: 'app', label: 'asks for help' },
        { from: 'staff', to: 'app', label: 'answers' },
        { from: 'app', to: 'tickets', label: 'keeps' },
        { from: 'app', to: 'sso', label: 'signs in with', arrows: 'both' },
        { from: 'app', to: 'crm', label: 'looks up', style: 'dashed' },
      ],
    }),
  ]);

export const diagramLong: Scene = (state) =>
  page('Long words', [
    diagramNode(state, '/d/long', {
      label: 'A diagram whose words are longer than its boxes, to show how they wrap and where they are cut',
      groups: [{ id: 'a', label: 'Customer-facing applications and their supporting services' }, { id: 'b', label: 'Data' }],
      boxes: [
        { id: 'portal', label: 'Self-service customer account management portal for business customers', detail: 'React single-page application served from the content delivery network', group: 'a' },
        { id: 'gateway', label: 'Gateway', detail: 'authenticates every request with short-lived tokens and forwards it', group: 'a' },
        { id: 'billing', label: 'Billing', group: 'a' },
        { id: 'warehouse', label: 'Analytical data warehouse with nightly extracts', detail: 'columnar', group: 'b', kind: 'store' },
        { id: 'Supercalifragilisticexpialidocious', label: 'Supercalifragilisticexpialidociousservice', group: 'b' },
      ],
      connections: [
        { from: 'portal', to: 'gateway', label: 'every request the portal makes on behalf of the signed-in customer' },
        { from: 'gateway', to: 'billing', label: 'invoices' },
        { from: 'billing', to: 'warehouse', label: 'nightly export of every invoice line' },
        { from: 'gateway', to: 'Supercalifragilisticexpialidocious' },
      ],
    }),
  ]);

/** Twelve groups of five boxes and 120 connections: the most a diagram draws. */
export function largest(): { groups: Rec[]; boxes: Rec[]; connections: Rec[] } {
  const groups: Rec[] = [];
  const boxes: Rec[] = [];
  const connections: Rec[] = [];
  const WORDS = ['Intake', 'Review', 'Pricing', 'Billing', 'Ledger', 'Search', 'Catalog', 'Accounts', 'Reports', 'Alerts', 'Archive', 'Exports'];
  for (let g = 0; g < 12; g++) {
    groups.push({ id: `g${g}`, label: `${WORDS[g]!} team` });
    for (let i = 0; i < 5; i++) boxes.push({ id: `b${g}-${i}`, label: `${WORDS[g]!} ${i + 1}`, detail: i % 2 === 0 ? 'service' : 'worker', group: `g${g}`, ...(i === 4 ? { kind: 'store' } : {}) });
  }
  for (let g = 0; g < 12; g++) for (let i = 0; i < 4; i++) connections.push({ from: `b${g}-${i}`, to: `b${g}-${i + 1}` });
  for (let g = 0; g < 11; g++) for (let i = 0; i < 5; i++) connections.push({ from: `b${g}-${i}`, to: `b${g + 1}-${(i + g) % 5}`, ...(i === 0 ? { label: 'hands over' } : {}) });
  for (let k = 0; connections.length < 120; k++) connections.push({ from: `b${k % 10}-${k % 5}`, to: `b${(k % 10) + 2}-${(k * 3) % 5}`, style: 'dashed' });
  return { groups, boxes, connections };
}

export const diagramLargest: Scene = (state) => page('The largest diagram', [diagramNode(state, '/d/largest', { label: 'Sixty boxes in twelve groups, with 120 connections', ...largest() })]);

export const diagramEdges: Scene = (state) => {
  // As the presenter gives it: the boxes within the bounds, and how many it left out.
  const over = diagramNode(state, '/d/over', { label: 'More than a diagram draws', ...largest() });
  return page('Empty and over the bounds', [diagramNode(state, '/d/empty', { label: 'Nothing yet', boxes: [] }), { ...over, display: { leftOut: { boxes: 6, connections: 0, groups: 0 } } as unknown as Json, degraded: ['6 boxes are not shown: a diagram shows at most 60'] }]);
};

export const DIAGRAM_SCENES: Record<string, Scene> = { diagram, diagramStory, diagramFlow, diagramCycle, diagramKinds, diagramLong, diagramLargest, diagramEdges };
