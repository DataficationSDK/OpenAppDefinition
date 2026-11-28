/**
 * The scenes of the look page: hand-built trees that use only the props,
 * slots and events the core catalog's control contracts declare, so they
 * show what real apps will look like.
 */
import type { Json, ViewNode } from '@openappdefinition/view';
import { n, tableNode } from './session.ts';
import type { Scene, SceneState, TableModel } from './session.ts';
import { DIAGRAM_SCENES } from './diagram-scenes.ts';
import { CHART_SCENES } from './chart-scenes.ts';
import { TEXT_SCENES } from './text-scenes.ts';
import { PALETTE_SCENES } from './palette-scenes.ts';

const SUBJECTS = [
  'Charged twice this month',
  'Accessibility issue with date picker',
  'How do I export my data?',
  'Delivery marked delivered but not here',
  'Two-factor codes not arriving',
  'Invoice shows wrong VAT number',
  'Refund not received for order',
  'App crashes when uploading photos',
  'Bulk import fails on row 214',
  'Need to change account owner',
  'Webhook deliveries failing',
  'Cannot cancel subscription',
  'Calendar integration disconnected',
  'Discount code rejected at checkout',
  'Shipping address will not update',
  'Feature request: dark mode on web',
  'Data missing after migration',
  'API returns 429 too often',
  'Upgrade to team plan',
  'Mobile app shows blank screen',
];
const PEOPLE = ['Elena Rossi', 'Gus Lindqvist', 'Ivan Petrov', 'Priya Nair', 'Omar Faris', 'Kemal Aydin', 'Ana Souza', 'Chloe Martin', 'Hana Sato', 'Ben Okafor', 'Dev Patel', 'Lucia Gomez', 'Nina Novak', 'Mo Rahman'];
const STATUSES = ['open', 'new', 'pending', 'open', 'solved', 'open', 'pending'];
const PRIORITIES = ['Normal', 'High', 'Normal', 'Urgent', 'Low', 'Normal', 'High', 'Normal'];

function tickets(count: number): Record<string, Json>[] {
  const out: Record<string, Json>[] = [];
  for (let i = 0; i < count; i++) {
    const day = 22 - Math.floor(i / 3);
    const month = day > 0 ? 11 : 10;
    const d = day > 0 ? day : 31 + day;
    out.push({
      id: `T-${(4120 - i).toString()}`,
      subject: SUBJECTS[(i * 7) % SUBJECTS.length] as string,
      requester: PEOPLE[(i * 5) % PEOPLE.length] as string,
      status: STATUSES[i % STATUSES.length] as string,
      priority: PRIORITIES[(i * 3) % PRIORITIES.length] as string,
      replies: (i * 7) % 13,
      refund: i % 4 === 0 ? Math.round(((i * 37) % 400) * 100 + 1999) / 100 : null,
      opened: `2026-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      escalated: i % 5 === 1,
    });
  }
  return out;
}

const TICKET_COLUMNS: Record<string, Json>[] = [
  { field: 'subject', label: 'Subject', sortable: true },
  { field: 'requester', label: 'Requester', sortable: true },
  { field: 'status', label: 'Status', format: 'custom', sortable: true },
  { field: 'priority', label: 'Priority', sortable: true },
  { field: 'replies', label: 'Replies', format: 'number', sortable: true },
  { field: 'refund', label: 'Refund', format: 'currency', currency: 'USD', sortable: true },
  { field: 'opened', label: 'Opened', format: 'date', sortable: true },
  { field: 'escalated', label: 'Escalated', format: 'boolean' },
];

const STATUS_TONE: Record<string, string> = { open: 'info', new: 'neutral', pending: 'warning', solved: 'success' };
const STATUS_WORDS: Record<string, string> = { open: 'Open', new: 'New', pending: 'Pending', solved: 'Solved' };

const statusBadge = (_item: Record<string, Json>, _c: Record<string, Json>, value: Json, key: string): ViewNode[] => [
  n('badge', { label: STATUS_WORDS[String(value)] ?? String(value), tone: STATUS_TONE[String(value)] ?? 'neutral' }, { key }),
];

const text = (value: string, style: 'body' | 'caption' | 'emphasis' = 'body', key?: string): ViewNode => n('text', { value, style }, key === undefined ? {} : { key });
const stack = (children: ViewNode[], props: Record<string, Json> = {}, key?: string): ViewNode => n('stack', props, { children, ...(key === undefined ? {} : { key }) });
const group = (title: string, children: ViewNode[], props: Record<string, Json> = {}, key?: string): ViewNode => n('group', { title, ...props }, { children, ...(key === undefined ? {} : { key }) });
const button = (label: string, props: Record<string, Json> = {}, key?: string, extra: Partial<ViewNode> = {}): ViewNode =>
  n('button', { label, ...props }, { events: ['press'], handled: ['press'], ...(key === undefined ? {} : { key }), ...extra });

function input(state: SceneState, name: string, key: string, props: Record<string, Json>, fallback: Json = null, extra: Partial<ViewNode> = {}): ViewNode {
  const value = state.get<Json>(key, 'value', fallback);
  return n(name, { ...props, value }, { key, events: ['change'], writable: { value: 'local' }, ...extra });
}

// Workspace: the content of a data workspace, as an app could write it with the core catalog.
const ALL_TICKETS = tickets(64);

export const workspace: Scene = (state) => {
  const hot = state.get<boolean>('/w/hot', 'value', false);
  const unassignedOnly = state.get<boolean>('/w/mine', 'value', false);
  const q = state.get<string | null>('/w/q', 'value', null);
  const needle = (q ?? '').trim().toLowerCase();
  const items = ALL_TICKETS.filter((t) => (!hot || t['priority'] === 'Urgent' || t['priority'] === 'High') && (!unassignedOnly || t['status'] === 'new') && (needle === '' || String(t['subject']).toLowerCase().includes(needle)));
  const table = tableNode(state, '/w/tickets', { label: 'Support tickets', columns: TICKET_COLUMNS, items, pageSize: 25, empty: 'No tickets match. Clear the search or the filters.' }, statusBadge);
  const root = stack(
    [
      // The view's leading figures are its summary, drawn in the band of its title.
      stack(
        [
          n('stat', { label: 'Open', value: 2847 }),
          n('stat', { label: 'Urgent', value: 4, trend: { direction: 'up', sentiment: 'negative', label: '2 since yesterday' } }),
          n('stat', { label: 'Unassigned', value: 21 }),
          n('stat', { label: 'Oldest open', value: '21 days' }),
        ],
        { direction: 'horizontal', gap: 'large' },
        '/w/stats',
      ),
      text('Updated a minute ago', 'caption'),
      stack(
        [
          input(state, 'toggle', '/w/hot', { label: 'Urgent and high only' }, false),
          input(state, 'toggle', '/w/mine', { label: 'New only' }, false),
          input(state, 'textInput', '/w/q', { label: 'Search subjects' }),
          text(`Showing ${items.length} of ${ALL_TICKETS.length}`, 'caption'),
        ],
        { direction: 'horizontal', gap: 'medium', align: 'end' },
        '/w/filters',
      ),
      table.node,
    ],
    { gap: 'large' },
    '/w',
  );
  return { title: 'Tickets', root, tables: [table.model] };
};

// Record: the workspace with a ticket opened beside it, a confirmation asked in place, a node's error, and the app's own sections.
export const record: Scene = (state) => {
  const base = workspace(state);
  const selected = state.get<Json[]>('/w/tickets', 'selected', [ALL_TICKETS[5]?.['id'] ?? null]);
  if (state.get<Json[] | null>('/w/tickets', 'selected', null) === null) state.set('/w/tickets', 'selected', selected);
  const ticket = ALL_TICKETS.find((t) => JSON.stringify(t['id']) === JSON.stringify(selected[0]));
  const asking = state.get<boolean>('/r/solve', 'asking', false);
  const solved = state.get<boolean>('/r/solve', 'solved', false);
  const failed = state.get<boolean>('/r/assign', 'failed', false);
  const fact = (label: string, value: string): ViewNode => stack([text(label, 'caption'), text(value, 'emphasis')], { gap: 'none' });
  const panel =
    ticket === undefined
      ? undefined
      : {
          title: String(ticket['subject']),
          root: stack(
            [
              text('The refund was approved on the 3rd but nothing has arrived on my card yet. Can you check where it is?'),
              n('grid', { columns: 2, gap: 'medium' }, { children: [fact('Requester', String(ticket['requester'])), fact('Assignee', 'Nobody yet'), fact('Priority', String(ticket['priority'])), fact('Status', solved ? 'Solved' : STATUS_WORDS[String(ticket['status'])] ?? 'Open')] }),
              stack(
                [
                  button(solved ? 'Reopen' : 'Mark solved', { emphasis: solved ? 'medium' : 'high' }, '/r/solve'),
                  button('Assign to me', { emphasis: 'medium' }, '/r/assign', failed ? { error: { code: 'action.refused', message: 'Only someone on the support team can take a ticket.', by: 'app' } } : {}),
                ],
                { direction: 'horizontal', gap: 'small' },
              ),
            ],
            { gap: 'large' },
            '/r',
          ),
          close: (st: SceneState) => st.set('/w/tickets', 'selected', []),
        };
  return {
    ...base,
    sections: [
      { key: 'tickets', view: 'tickets', label: 'Tickets', icon: 'chat', count: null, current: true },
      { key: 'overview', view: 'overview', label: 'Overview', icon: 'star', count: null, current: false },
    ],
    actions: {
      ...(base.actions ?? {}),
      '/r/solve': (st) => (solved ? st.set('/r/solve', 'solved', false) : st.set('/r/solve', 'asking', true)),
      '/r/assign': (st) => st.set('/r/assign', 'failed', true),
    },
    ...(panel === undefined ? {} : { panel }),
    questions: asking
      ? [
          {
            question: { id: 'solve', kind: 'event', key: '/r/solve', action: 'markSolved', part: [], description: 'Marks the ticket solved', message: { text: 'Mark this ticket solved? The requester is told by email.', by: 'app' }, input: {}, cut: [], agent: null } as never,
            answer: (st: SceneState, yes: boolean) => {
              st.set('/r/solve', 'asking', false);
              if (yes) st.set('/r/solve', 'solved', true);
            },
          },
        ]
      : [],
  };
};

// Cards: one large value per card, a progress bar, a short list and a button row.
export const cards: Scene = (state) => {
  const costs: { id: string; label: string; note: string; amount: number }[] = [
    { id: 'flights', label: 'Flights', note: 'Booked', amount: 780 },
    { id: 'stay', label: 'Apartment in Alfama, 7 nights', note: 'Not booked', amount: 980 },
    { id: 'food', label: 'Food and tours', note: 'Not booked', amount: 200 },
    { id: 'trains', label: 'Trains and trams', note: 'Not booked', amount: 95 },
    { id: 'insurance', label: 'Travel insurance', note: 'Not booked', amount: 85 },
  ];
  const tasks = [
    { id: 'flights', label: 'Book flights', done: true },
    { id: 'stay', label: 'Book somewhere to stay', done: false },
    { id: 'passports', label: 'Check passports and visas', done: true },
    { id: 'insurance', label: 'Arrange travel insurance', done: false },
    { id: 'pack', label: 'Pack', done: false },
  ];
  const doneCount = tasks.filter((t) => state.get<boolean>(`/c/task/${t.id}`, 'value', t.done)).length;
  const costList = n('list', { label: 'Costs', items: costs as unknown as Json, itemKey: 'id' }, {
    key: '/c/costs',
    display: { count: costs.length },
    slots: {
      item: costs.map((c) => ({
        id: c.id,
        nodes: [
          stack([stack([text(c.label, 'emphasis'), text(c.note, 'caption')], { gap: 'small' }), text(`$${c.amount.toLocaleString('en-US')}`, 'emphasis')], { direction: 'horizontal', align: 'center' }, `/c/costs/item[${c.id}]`),
        ],
      })),
    },
  });
  const taskList = n('list', { label: 'Before you go', items: tasks as unknown as Json, itemKey: 'id' }, {
    key: '/c/tasks',
    display: { count: tasks.length },
    slots: { item: tasks.map((t) => ({ id: t.id, nodes: [input(state, 'toggle', `/c/task/${t.id}`, { label: t.label }, t.done)] })) },
  });
  const root = stack(
    [
      group(
        'Next trip',
        [
          stack(
            [
              stack([n('heading', { value: 'Lisbon', level: 1 }), text('12 to 19 May 2027, 7 nights')], { gap: 'small' }),
              n('stat', { label: 'days to go', value: 170 }),
            ],
            { direction: 'horizontal', align: 'end' },
            '/c/hero/row',
          ),
        ],
        { emphasis: 'high' },
        '/c/hero',
      ),
      n('grid', { columns: 2, gap: 'large' }, {
        key: '/c/grid',
        children: [
          group('Costs', [n('stat', { label: 'Total cost', value: 2140, format: 'currency', currency: 'USD' }), text('$1,360 of it is not booked yet', 'caption'), costList, button('Add a cost', { icon: 'add' }, '/c/add')], { emphasis: 'high' }, '/c/costs-card'),
          stack(
            [
              group(
                'Savings',
                [
                  n('stat', { label: 'Saved so far', value: 1280, format: 'currency', currency: 'USD', trend: { direction: 'up', sentiment: 'positive', label: '$120 this month' } }),
                  n('progress', { label: 'Toward the trip', value: 1280, max: 2140, format: 'currency', currency: 'USD' }),
                  text('$860 to go. At this pace you reach it in March.'),
                  stack([button('Add cash savings', { emphasis: 'high' }, '/c/cash'), button('See deposits', { emphasis: 'medium' }, '/c/deposits'), button('Share', { emphasis: 'low', icon: 'share' }, '/c/share')], { direction: 'horizontal', gap: 'small' }),
                ],
                { emphasis: 'high' },
                '/c/savings',
              ),
              group('Before you go', [text(`${doneCount} of ${tasks.length} done`, 'caption'), taskList], { emphasis: 'high' }, '/c/before'),
            ],
            { gap: 'large' },
            '/c/right',
          ),
        ],
      }),
    ],
    { gap: 'large' },
    '/c',
  );
  return { title: 'Trip planner', root, tables: [] };
};

// Form: a long form the way the examples write one.
export const form: Scene = (state) => {
  const attempted = state.get<boolean>('/f/form', 'attempted', false);
  const required = (key: string, fallback: Json = null): boolean => {
    const v = state.get<Json>(key, 'value', fallback);
    return v === null || v === '' || (Array.isArray(v) && v.length === 0);
  };
  const missing = ['/f/what', '/f/vendor', '/f/category'].filter((k) => required(k));
  const problem = (key: string, message: string): Partial<ViewNode> => (required(key) ? { problems: [{ code: 'required', message }] } : {});
  const fileRefs = [
    { id: 'file-1', name: 'quote-acme-desks.pdf', mediaType: 'application/pdf', size: 184_320 },
    { id: 'file-2', name: 'photo-of-current-desk.jpg', mediaType: 'image/jpeg', size: 2_480_000 },
  ];
  const formNode = n('form', { label: 'Purchase request', submitLabel: 'Submit for approval', cancelLabel: 'Cancel' }, {
    key: '/f/form',
    events: ['submit', 'cancel'],
    handled: ['submit', 'cancel'],
    display: { valid: missing.length === 0, attempted, invalid: missing } as unknown as Json,
    children: [
      group(
        'What you are buying',
        [
          input(state, 'textInput', '/f/what', { label: 'What do you want to buy?', required: true, maxLength: 120, hint: 'One line, as it appears on the quote.' }, null, problem('/f/what', 'Say what you want to buy.')),
          stack(
            [
              input(state, 'numberInput', '/f/amount', { label: 'Total price', format: 'currency', currency: 'USD', min: 0.01, required: true }, -40, { problems: [{ code: 'error', message: 'The price must be more than zero.' }] }),
              input(state, 'numberInput', '/f/qty', { label: 'Quantity', min: 1, step: 1 }, 4),
              input(state, 'numberInput', '/f/tax', { label: 'Tax rate', format: 'percent', min: 0, max: 1 }, 0.2),
            ],
            { direction: 'horizontal', gap: 'medium' },
          ),
          input(state, 'textInput', '/f/vendor', { label: 'Vendor', required: true }, 'Acme Office Supply'),
          input(state, 'choice', '/f/category', { label: 'Category', required: true, options: [{ value: 'equipment', label: 'Equipment' }, { value: 'software', label: 'Software' }, { value: 'services', label: 'Services', description: 'Consulting, training and repairs' }] }, null, problem('/f/category', 'Choose a category.')),
          input(state, 'choice', '/f/cost-centre', { label: 'Cost centre', options: [{ value: 'ops', label: 'Operations' }, { value: 'eng', label: 'Engineering' }, { value: 'sales', label: 'Sales' }, { value: 'support', label: 'Support' }, { value: 'finance', label: 'Finance' }, { value: 'people', label: 'People' }] }, 'eng'),
          input(state, 'textInput', '/f/why', { label: 'Why is it needed?', multiline: true, hint: 'A sentence or two for the approver.' }, 'Two standing desks for the new support hires starting in January.'),
        ],
        {},
        '/f/g1',
      ),
      group(
        'Delivery and contact',
        [
          stack(
            [
              input(state, 'dateInput', '/f/needed', { label: 'Needed by', mode: 'date', hint: 'Optional' }, '2027-01-08'),
              input(state, 'dateInput', '/f/call', { label: 'Call the vendor at', mode: 'datetime' }, '2026-12-02T15:30:00Z'),
              input(state, 'dateInput', '/f/window', { label: 'Delivery window starts', mode: 'time' }, '09:00'),
            ],
            { direction: 'horizontal', gap: 'medium' },
          ),
          input(state, 'textInput', '/f/email', { label: 'Vendor contact email', kind: 'email' }, 'orders@acme', { problems: [{ code: 'error', message: 'Enter an email address such as name@example.com.' }] }),
          input(state, 'textInput', '/f/phone', { label: 'Phone', kind: 'phone' }, null, { disabled: true }),
          input(state, 'multiChoice', '/f/notify', { label: 'Tell these people when it is approved', options: [{ value: 'me', label: 'Me' }, { value: 'manager', label: 'My manager' }, { value: 'finance', label: 'Finance' }] }, ['me', 'manager']),
          input(state, 'slider', '/f/urgency', { label: 'How urgent is it?', min: 0, max: 10, step: 1 }, 6),
          input(state, 'toggle', '/f/split', { label: 'Split the cost with another team' }, false),
          input(state, 'fileInput', '/f/files', { label: 'Quotes and photos', multiple: true, accept: ['document', 'image'] }, fileRefs as unknown as Json),
        ],
        {},
        '/f/g2',
      ),
      text('This is over the approval limit of $1,000, so it goes to finance as well.', 'caption'),
    ],
  });
  return { title: 'New purchase request', root: formNode, tables: [] };
};

// Nested: groups three deep at mixed emphasis, the way the examples nest them.
export const nested: Scene = (state) => {
  const reports = tableNode(state, '/n/reports', {
    label: 'Sent reports',
    columns: [
      { field: 'site', label: 'Site', sortable: true },
      { field: 'sent', label: 'Sent', format: 'date', sortable: true },
      { field: 'problems', label: 'Problems', format: 'number', sortable: true },
    ],
    items: [
      { id: 'r1', site: 'Harbour Street 12', sent: '2026-11-18', problems: 2 },
      { id: 'r2', site: 'Mill Lane depot', sent: '2026-11-11', problems: 0 },
      { id: 'r3', site: 'North school annex', sent: '2026-10-29', problems: 5 },
    ],
  });
  const root = stack(
    [
      group(
        'Start an inspection',
        [
          input(state, 'textInput', '/n/site', { label: 'Site name', required: true }),
          group(
            'Kitchen',
            [
              text('Everything in the kitchen and the utility room.', 'caption'),
              group('Gas cooker', [input(state, 'choice', '/n/gas', { label: 'Condition', options: [{ value: 'ok', label: 'Fine' }, { value: 'fix', label: 'Needs work' }, { value: 'na', label: 'Not there' }] }, 'ok'), button('Take a photo', { icon: 'camera' }, '/n/photo')], { emphasis: 'high', description: 'Asked for high emphasis inside a card, drawn as a section.' }, '/n/inner-high'),
              group('Ventilation', [input(state, 'toggle', '/n/vent', { label: 'Extractor works' }, true)], { emphasis: 'low' }, '/n/low'),
            ],
            { emphasis: 'medium' },
            '/n/kitchen',
          ),
          button('Start', { emphasis: 'high' }, '/n/start'),
        ],
        { emphasis: 'high' },
        '/n/card',
      ),
      group(
        'Sent reports',
        [
          group('This month', [reports.node, n('chart', { kind: 'bar', label: 'Problems found per week', category: 'week', items: [{ week: 'Week 44', found: 3 }, { week: 'Week 45', found: 1 }, { week: 'Week 46', found: 4 }, { week: 'Week 47', found: 2 }], series: [{ field: 'found', label: 'Problems' }] }, { key: '/n/chart', events: ['select'] })], { emphasis: 'high' }, '/n/month'),
        ],
        { emphasis: 'medium', description: 'A card inside a section is still a card.' },
        '/n/sent',
      ),
      group('Plain group', [group('Card inside a plain group', [text('A low-emphasis group draws nothing of its own, so a card inside it is fine.')], { emphasis: 'high' }, '/n/plain-card')], { emphasis: 'low' }, '/n/plain'),
    ],
    { gap: 'large' },
    '/n',
  );
  return { title: 'Site inspections', root, tables: [reports.model] };
};

// Controls: every core control, once per state.
export const controls: Scene = (state) => {
  const dialogOpen = state.get<boolean>('/k/dialog', 'open', false);
  const tabsSelected = state.get<number>('/k/tabs', 'selected', 0);
  const emptyTable = tableNode(state, '/k/table-empty', { label: 'Expenses', columns: [{ field: 'what', label: 'What' }, { field: 'amount', label: 'Amount', format: 'currency', currency: 'USD' }], items: [], empty: 'No expenses yet. Add one to get started.' });
  const smallTable = tableNode(state, '/k/table-small', {
    label: 'Recent',
    columns: [{ field: 'what', label: 'What', sortable: true }, { field: 'amount', label: 'Amount', format: 'currency', currency: 'USD', sortable: true }, { field: 'paid', label: 'Paid', format: 'boolean' }],
    items: [{ id: 'a', what: 'Taxi to the airport', amount: 42.5, paid: true }, { id: 'b', what: 'Hotel, two nights', amount: 318, paid: false }, { id: 'c', what: 'Team lunch', amount: 96.2, paid: true }],
  });
  const disabledTable = tableNode(state, '/k/table-disabled', { label: 'Locked', columns: [{ field: 'what', label: 'What' }, { field: 'amount', label: 'Amount', format: 'currency', currency: 'USD' }], items: [{ id: 'x', what: 'Conference ticket', amount: 640 }], disabled: true });
  const section = (title: string, children: ViewNode[], key: string): ViewNode => group(title, [stack(children, { direction: 'horizontal', gap: 'large', align: 'start' })], {}, key);
  const tabs = n('tabs', { label: 'Sections', selected: tabsSelected }, {
    key: '/k/tabs',
    events: ['change'],
    writable: { selected: 'local' },
    display: { selected: tabsSelected, tabs: [{ index: 0, label: 'Overview' }, { index: 1, label: 'Costs' }, { index: 2, label: 'People' }] } as unknown as Json,
    children: [text(['The overview panel.', 'The costs panel.', 'The people panel.'][tabsSelected] ?? '', 'body', `/k/tabs/${tabsSelected}`)],
  });
  const listItems = ['Taxi to the airport', 'Hotel, two nights', 'Team lunch'];
  const list = n('list', { label: 'Expenses', items: listItems as unknown as Json }, {
    key: '/k/list',
    events: ['select'],
    handled: ['select'],
    display: { count: 3 },
    slots: { item: listItems.map((t, i) => ({ id: String(i), nodes: [text(t, 'body', `/k/list/item[${i}]`)] })) },
  });
  const emptyList = n('list', { label: 'Nothing', items: [], empty: 'No deposits yet.' }, { key: '/k/list-empty', display: { count: 0 } });
  const root = stack(
    [
      section('Buttons', [
        button('Save changes', { emphasis: 'high' }, '/k/b1'),
        button('Export', { emphasis: 'medium', icon: 'download' }, '/k/b2'),
        button('Cancel', { emphasis: 'low' }, '/k/b3'),
        button('Delete report', { emphasis: 'high', destructive: true }, '/k/b4'),
        button('Remove', { emphasis: 'medium', destructive: true, icon: 'delete' }, '/k/b5'),
        button('Disabled', { emphasis: 'high' }, '/k/b6', { disabled: true }),
        button('Disabled', { emphasis: 'medium' }, '/k/b7', { disabled: true }),
      ], '/k/buttons'),
      section('Links and badges', [
        n('link', { label: 'Open the report', view: 'report' }, { key: '/k/l1', events: ['activate'], display: { target: 'view' } }),
        n('link', { label: 'Pricing', url: 'https://www.example.com/pricing' }, { key: '/k/l2', events: ['activate'], display: { target: 'url' } }),
        n('link', { label: 'Not available', view: 'gone' }, { key: '/k/l3', events: ['activate'], disabled: true, display: { target: 'view' } }),
        n('badge', { label: 'Draft' }),
        n('badge', { label: 'Open', tone: 'info' }),
        n('badge', { label: 'Approved', tone: 'success' }),
        n('badge', { label: 'Overdue', tone: 'warning' }),
        n('badge', { label: 'Urgent', tone: 'danger' }),
      ], '/k/links'),
      section('Text and headings', [
        stack([n('heading', { value: 'Heading level 1', level: 1 }), n('heading', { value: 'Heading level 2', level: 2 }), n('heading', { value: 'Heading level 3', level: 3 })], { gap: 'small' }),
        stack([text('Body text reads at a comfortable size, with enough room between lines for a paragraph of a few sentences.'), text('Caption text, for notes under a figure.', 'caption'), text('Emphasis text, for a short line that matters.', 'emphasis')], { gap: 'small' }),
        stack([n('icon', { name: 'calendar', label: 'Calendar' }), n('icon', { name: 'star' }), n('icon', { name: 'warning', label: 'Warning' }), n('divider', {}), n('divider', { label: 'Or' })], { gap: 'small' }),
      ], '/k/text'),
      section('Figures', [
        n('stat', { label: 'Approved this month', value: 18240.5, format: 'currency', currency: 'USD' }),
        n('stat', { label: 'Waiting', value: 12, trend: { direction: 'up', sentiment: 'negative', label: '3 more than last week' } }),
        n('stat', { label: 'Answered within a day', value: 0.92, format: 'percent', trend: { direction: 'up', sentiment: 'positive', label: 'up 4 points' } }),
        n('stat', { label: 'Oldest open', value: '21 days' }),
      ], '/k/stats'),
      section('Progress and alerts', [
        stack([n('progress', { label: 'Items answered', value: 7, max: 12 }), n('progress', { label: 'Loading tickets' }), n('progress', { label: 'Saved', value: 2140, max: 2140, format: 'currency', currency: 'USD' })], { gap: 'medium' }),
        stack([
          n('alert', { title: 'Saved', message: 'Your changes are saved on this device.', tone: 'success' }),
          n('alert', { title: 'Heads up', message: 'Prices change on 1 January.', tone: 'info' }),
          n('alert', { title: 'No connection', message: 'Everything is kept here and sent when you are back online.', tone: 'warning', dismissible: true }, { events: ['dismiss'] }),
          n('alert', { title: 'The report could not be sent', message: 'The server did not answer. Try again in a minute.', tone: 'danger' }),
        ], { gap: 'small' }),
      ], '/k/progress'),
      section('Text fields', [
        input(state, 'textInput', '/k/t1', { label: 'Site name', hint: 'As it appears on the permit.' }),
        input(state, 'textInput', '/k/t2', { label: 'Company', required: true }, 'Acme Surveys'),
        input(state, 'textInput', '/k/t3', { label: 'Email', kind: 'email', required: true }, 'sam@', { problems: [{ code: 'error', message: 'Enter an email address such as name@example.com.' }] }),
        input(state, 'textInput', '/k/t4', { label: 'Reference' }, 'INS-2291', { disabled: true }),
        input(state, 'textInput', '/k/t5', { label: 'Notes', multiline: true }, 'Back door sticks in wet weather.'),
      ], '/k/textfields'),
      section('Numbers and dates', [
        input(state, 'numberInput', '/k/n1', { label: 'Amount', format: 'currency', currency: 'USD' }, 1250.5),
        input(state, 'numberInput', '/k/n2', { label: 'Discount', format: 'percent' }, 0.15),
        input(state, 'numberInput', '/k/n3', { label: 'Seats', min: 1 }, 0, { problems: [{ code: 'error', message: 'At least 1 seat.' }] }),
        input(state, 'dateInput', '/k/d1', { label: 'Leaving on' }, '2027-05-12'),
        input(state, 'dateInput', '/k/d2', { label: 'Starts at', mode: 'time' }, '09:30', { disabled: true }),
        input(state, 'slider', '/k/s1', { label: 'Volume', min: 0, max: 100, step: 5 }, 40),
      ], '/k/numbers'),
      section('Choices', [
        input(state, 'toggle', '/k/g1', { label: 'Email me a copy' }, true),
        input(state, 'toggle', '/k/g2', { label: 'Share with the team' }, false),
        input(state, 'toggle', '/k/g3', { label: 'Locked setting' }, true, { disabled: true }),
        input(state, 'choice', '/k/c1', { label: 'Size', options: [{ value: 's', label: 'Small' }, { value: 'm', label: 'Medium' }, { value: 'l', label: 'Large' }] }, 'm'),
        input(state, 'choice', '/k/c2', { label: 'Country', required: true, options: ['Portugal', 'Spain', 'France', 'Italy', 'Germany', 'Ireland'].map((c) => ({ value: c, label: c })) }, null, { problems: [{ code: 'error', message: 'Choose a country.' }] }),
        input(state, 'multiChoice', '/k/m1', { label: 'Remind me', options: [{ value: 'week', label: 'A week before' }, { value: 'day', label: 'A day before' }] }, ['day'], { disabled: true }),
        input(state, 'fileInput', '/k/f1', { label: 'Receipt' }, []),
      ], '/k/choices'),
      section('Collections', [
        stack([list, emptyList], { gap: 'medium' }),
        stack([smallTable.node, disabledTable.node], { gap: 'medium' }),
        emptyTable.node,
      ], '/k/collections'),
      section('Tabs, dialog and drawing', [
        tabs,
        stack([button('Open a dialog', {}, '/k/open-dialog'), n('dialog', { label: 'Discard this draft?', open: dialogOpen, dismissible: true }, { key: '/k/dialog', events: ['dismiss'], children: [text('The answers you gave are lost.'), stack([button('Discard', { emphasis: 'high', destructive: true }, '/k/discard'), button('Keep editing', { emphasis: 'medium' }, '/k/keep')], { direction: 'horizontal', gap: 'small' })] })], { gap: 'small' }),
        n('canvas', { label: 'Board', summary: 'A ball in the middle of a green field.', aspect: 2, scene: [{ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'surfaceSunken' }, { kind: 'circle', id: 'ball', x: 0.5, y: 0.5, r: 0.06, fill: 'accent' }, { kind: 'text', x: 0.5, y: 0.15, text: 'Score 3', size: 0.05, fill: 'text' }] }, { key: '/k/canvas', events: ['pointer'] }),
        n('image', { alt: 'The front of the house', source: null, size: 'medium' }),
      ], '/k/misc'),
      section('Shown in a simpler form', [
        n('stack', {}, { key: '/k/fallback', control: null, replaced: { requested: 'com.example.maps:map', by: 'placeholder', note: 'not available' }, accessibility: { role: 'note', alternateRoles: [], label: 'Map of the site', keyboard: [] } }),
        n('placeholder', {}, { key: '/look/expected-failure', control: 'com.example.look:broken', accessibility: { role: 'note', alternateRoles: [], label: 'Floor plan', keyboard: [] } }),
      ], '/k/simpler'),
    ],
    { gap: 'large' },
    '/k',
  );
  return {
    title: 'Every control',
    root,
    tables: [emptyTable.model, smallTable.model, disabledTable.model],
    actions: {
      '/k/open-dialog': (s) => s.set('/k/dialog', 'open', true),
      '/k/dialog': (s) => s.set('/k/dialog', 'open', false),
      '/k/discard': (s) => s.set('/k/dialog', 'open', false),
      '/k/keep': (s) => s.set('/k/dialog', 'open', false),
    },
  };
};

// Charts: each kind with one, three and eight series.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'];
const SERIES = ['Support', 'Sales', 'Billing', 'Product', 'Legal', 'People', 'Finance', 'Ops'];

function seriesItems(count: number): { items: Record<string, Json>[]; series: Record<string, Json>[] } {
  const items = MONTHS.map((m, i) => {
    const row: Record<string, Json> = { month: m };
    for (let s = 0; s < count; s++) row[`s${s}`] = Math.round(20 + 14 * Math.sin(i / 1.7 + s) + s * 6 + i * (s % 3));
    return row;
  });
  return { items, series: SERIES.slice(0, count).map((label, s) => ({ field: `s${s}`, label })) };
}

export const charts: Scene = () => {
  const out: ViewNode[] = [];
  for (const kind of ['bar', 'line', 'area'] as const) {
    for (const count of [1, 3, 8]) {
      const { items, series } = seriesItems(count);
      out.push(n('chart', { kind, label: `${kind[0]!.toUpperCase()}${kind.slice(1)}, ${count} series`, category: 'month', items, series, stacked: kind === 'area' && count === 8 }, { key: `/ch/${kind}${count}`, events: ['select'], handled: ['select'] }));
    }
  }
  const slices = (count: number) => ({ items: SERIES.slice(0, count).map((s, i) => ({ team: s, tickets: [42, 28, 17, 12, 9, 7, 5, 3][i] ?? 1 })), series: [{ field: 'tickets', label: 'Tickets' }] });
  for (const count of [1, 3, 8]) out.push(n('chart', { kind: 'pie', label: `Pie, ${count} ${count === 1 ? 'slice' : 'slices'}`, category: 'team', ...slices(count) } as Record<string, Json>, { key: `/ch/pie${count}`, events: ['select'] }));
  for (const count of [1, 3, 8]) {
    const items: Record<string, Json>[] = [];
    for (let i = 0; i < 12; i++) {
      const row: Record<string, Json> = { size: 10 + i * 7 };
      for (let s = 0; s < count; s++) row[`s${s}`] = Math.round(30 + 20 * Math.cos(i / 2 + s * 1.3) + s * 4);
      items.push(row);
    }
    out.push(n('chart', { kind: 'scatter', label: `Scatter, ${count} series`, category: 'size', items, series: SERIES.slice(0, count).map((label, s) => ({ field: `s${s}`, label })) }, { key: `/ch/scatter${count}`, events: ['select'] }));
  }
  out.push(n('chart', { kind: 'bar', label: 'Revenue by quarter', category: 'q', format: 'currency', currency: 'USD', items: [{ q: 'Q1', rev: 182000 }, { q: 'Q2', rev: 214500 }, { q: 'Q3', rev: 198250 }, { q: 'Q4', rev: 251000 }], series: [{ field: 'rev', label: 'Revenue' }] }, { key: '/ch/money', events: ['select'] }));
  out.push(n('chart', { kind: 'bar', label: 'No data yet', category: 'q', items: [], series: [{ field: 'rev', label: 'Revenue' }] }, { key: '/ch/empty' }));
  return { title: 'Charts', root: n('grid', { columns: 3, gap: 'large' }, { key: '/ch', children: out }), tables: [] };
};

// Tables: empty, multiple selection, wide, long text, three rows.
export const tables: Scene = (state) => {
  const models: TableModel[] = [];
  const add = (t: { node: ViewNode; model: TableModel }): ViewNode => {
    models.push(t.model);
    return t.node;
  };
  const wideColumns: Record<string, Json>[] = [
    { field: 'id', label: 'Order', sortable: true },
    { field: 'customer', label: 'Customer', sortable: true },
    { field: 'city', label: 'City' },
    { field: 'country', label: 'Country' },
    { field: 'items', label: 'Items', format: 'number', sortable: true },
    { field: 'subtotal', label: 'Subtotal', format: 'currency', currency: 'EUR', sortable: true },
    { field: 'tax', label: 'Tax', format: 'currency', currency: 'EUR' },
    { field: 'discount', label: 'Discount', format: 'percent' },
    { field: 'total', label: 'Total', format: 'currency', currency: 'EUR', sortable: true },
    { field: 'ordered', label: 'Ordered', format: 'datetime', sortable: true },
    { field: 'shipped', label: 'Shipped', format: 'date' },
    { field: 'gift', label: 'Gift', format: 'boolean' },
    { field: 'channel', label: 'Channel' },
    { field: 'state', label: 'State', format: 'custom' },
  ];
  const cities = [['Lisbon', 'Portugal'], ['Porto', 'Portugal'], ['Madrid', 'Spain'], ['Lyon', 'France'], ['Turin', 'Italy'], ['Cork', 'Ireland'], ['Leipzig', 'Germany']];
  const wideItems = Array.from({ length: 12 }, (_, i) => {
    const sub = Math.round((120 + ((i * 137) % 900)) * 100) / 100;
    const c = cities[i % cities.length]!;
    return { id: `A-${1180 + i}`, customer: PEOPLE[(i * 3) % PEOPLE.length]!, city: c[0]!, country: c[1]!, items: 1 + ((i * 5) % 9), subtotal: sub, tax: Math.round(sub * 23) / 100, discount: i % 3 === 0 ? 0.1 : 0, total: Math.round(sub * 1.23 * 100) / 100, ordered: `2026-11-${String(20 - i).padStart(2, '0')}T${String(8 + (i % 9)).padStart(2, '0')}:15:00Z`, shipped: i % 4 === 3 ? null : `2026-11-${String(21 - i).padStart(2, '0')}`, gift: i % 4 === 0, channel: ['Web', 'App', 'Phone'][i % 3]!, state: ['paid', 'shipped', 'refunded', 'paid'][i % 4]! };
  });
  const stateBadge = (_i: Record<string, Json>, _c: Record<string, Json>, v: Json, key: string): ViewNode[] => [n('badge', { label: v === 'paid' ? 'Paid' : v === 'shipped' ? 'Shipped' : 'Refunded', tone: v === 'paid' ? 'success' : v === 'shipped' ? 'info' : 'danger' }, { key })];
  const root = stack(
    [
      group('Empty', [add(tableNode(state, '/tb/empty', { label: 'Deposits', columns: [{ field: 'when', label: 'When', format: 'date' }, { field: 'amount', label: 'Amount', format: 'currency', currency: 'USD' }, { field: 'note', label: 'Note' }], items: [], empty: 'No deposits yet. Add cash savings to see them here.' }))], {}, '/tb/g1'),
      group('Several rows can be picked', [add(tableNode(state, '/tb/multi', { label: 'Tickets to merge', columns: TICKET_COLUMNS.slice(0, 5), items: ALL_TICKETS.slice(0, 6), selection: 'multiple' }, statusBadge))], {}, '/tb/g2'),
      group('Fourteen columns', [add(tableNode(state, '/tb/wide', { label: 'Orders', columns: wideColumns, items: wideItems }, stateBadge))], {}, '/tb/g3'),
      group('Long text in cells', [
        add(tableNode(state, '/tb/long', {
          label: 'Findings',
          columns: [{ field: 'item', label: 'Item' }, { field: 'finding', label: 'Finding' }, { field: 'cost', label: 'Estimated cost', format: 'currency', currency: 'GBP' }],
          items: [
            { id: 1, item: 'Roof', finding: 'Three slates are cracked above the rear bedroom and the flashing around the chimney has lifted along most of its length, letting water in during heavy rain.', cost: 1450 },
            { id: 2, item: 'Electrics', finding: 'Consumer unit is old but sound. No RCD protection on the kitchen circuit.', cost: 380 },
            { id: 3, item: 'A very long item name that keeps going to show how a column copes with it', finding: 'Fine.', cost: 0 },
          ],
        })),
      ], {}, '/tb/g4'),
      group('Three rows', [add(tableNode(state, '/tb/three', { label: 'Team', columns: [{ field: 'name', label: 'Name', sortable: true }, { field: 'role', label: 'Role' }, { field: 'since', label: 'Since', format: 'date', sortable: true }, { field: 'admin', label: 'Admin', format: 'boolean' }], items: [{ id: 1, name: 'Riley Chen', role: 'Support lead', since: '2023-04-03', admin: true }, { id: 2, name: 'Jordan Park', role: 'Agent', since: '2024-09-16', admin: false }, { id: 3, name: 'Taylor Brooks', role: 'Agent', since: '2025-01-27', admin: false }] }))], {}, '/tb/g5'),
    ],
    { gap: 'large' },
    '/tb',
  );
  return { title: 'Tables', root, tables: models };
};

export const SCENES: Record<string, Scene> = { workspace, record, cards, form, nested, controls, charts, ...CHART_SCENES, tables, ...DIAGRAM_SCENES, ...TEXT_SCENES, ...PALETTE_SCENES };
