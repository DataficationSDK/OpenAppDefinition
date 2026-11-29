/**
 * Boards whose lists share a `moveGroup` and handle `move`, as an app
 * writes them, for the tests of moving items through the lists themselves.
 *
 * - `TASK_BOARD`: four lists repeated with `each` ("To do", "Doing", "Done"
 *   and an empty "Blocked"), cards with a note and a Flag button, a card
 *   without a key of its own (held in place), "Done" taking at most three
 *   cards, and a dialog with two lists of the same group.
 * - `PLAN_BOARD`: two lists over different collections whose items share
 *   keys (a backlog and a sprint, each with an item "1").
 */

const card = (id: string, title: string, column: string, note = ''): Record<string, unknown> => ({ id, ref: id, title, column, note, flagged: false });

export const TASK_CARDS = [
  card('c1', 'Write the release notes', 'todo', 'Cover the new export formats.'),
  card('c2', 'Pick a date for the beta', 'todo'),
  // No key of its own: the list holds it in place.
  { id: 'p1', title: 'Read the board rules', column: 'todo', note: 'Pinned for everyone.', flagged: false },
  card('c3', 'Fix the slow first load', 'doing', 'Most of the time goes into reading the settings twice.'),
  card('c4', 'Translate the sign-in page', 'doing'),
  card('c5', 'Round the totals in reports', 'done'),
  card('c6', 'Keep the last filter', 'done', 'Shipped in the spring update.'),
  card('i1', 'Answer the survey', 'inbox'),
  card('i2', 'Order new badges', 'inbox'),
];

const which = { description: 'Which card.', type: 'string' };

const list = (label: string, column: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  control: 'core:list',
  props: { label, moveGroup: 'tasks', itemKey: 'ref', empty: 'Nothing here yet.', items: `=state.cards.filter(c, c.column == '${column}')` },
  on: { move: { run: 'moveCard', with: { id: '=event.item.id', column } } },
  slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
  ...extra,
});

/** A copy with nothing shared, as a document read from a file. */
const copy = (doc: Record<string, unknown>): Record<string, unknown> => JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;

export const TASK_BOARD: Record<string, unknown> = copy({
  oad: '0.2',
  id: 'com.example.task-board',
  version: '1.0.0',
  meta: { name: 'Task board', description: 'The tasks of a small team, one list for each status.', icon: 'dashboard' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  types: {
    Card: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'title', 'column', 'note', 'flagged'],
      properties: { id: { type: 'string' }, ref: { type: 'string' }, title: { type: 'string' }, column: { type: 'string' }, note: { type: 'string' }, flagged: { type: 'boolean' } },
    },
    Column: { type: 'object', additionalProperties: false, required: ['id', 'label'], properties: { id: { type: 'string' }, label: { type: 'string' } } },
  },
  state: {
    cards: { type: 'Card[]', key: 'id', conflict: 'merge', description: 'Every card.', initial: TASK_CARDS },
    columns: {
      type: 'Column[]',
      key: 'id',
      conflict: 'merge',
      description: 'The lists of the board, in order.',
      initial: [
        { id: 'todo', label: 'To do' },
        { id: 'doing', label: 'Doing' },
        { id: 'done', label: 'Done' },
        { id: 'blocked', label: 'Blocked' },
      ],
    },
    moves: { type: 'integer', description: 'How many moves the app carried out.', initial: 0 },
    picked: { type: 'string', description: 'The card picked last.', initial: '' },
    sorting: { type: 'boolean', description: 'Whether the inbox dialog is open.', initial: false },
  },
  actions: {
    moveCard: {
      description: 'Move a card to another list.',
      input: { id: which, column: { description: 'The list to move it to.', type: 'string' } },
      require: [
        { message: 'That card is not on the board.', that: 'state.cards.exists(c, c.id == input.id)' },
        { message: 'Done holds three cards at most. Finish one before adding another.', that: "input.column != 'done' || state.cards.count(c, c.column == 'done') < 3" },
      ],
      steps: [
        { set: 'state.cards[id=input.id].column', to: '=input.column' },
        { set: 'state.moves', to: '=state.moves + 1' },
      ],
    },
    flag: { description: 'Flag a card.', input: { id: which }, steps: [{ set: 'state.cards[id=input.id].flagged', to: '=!state.cards.find(c, c.id == input.id).flagged' }] },
    pick: { description: 'Pick a card.', input: { id: which }, steps: [{ set: 'state.picked', to: '=input.id' }] },
    addCard: {
      description: 'Add a card to the top of To do.',
      input: { id: which, title: { description: 'Its title.', type: 'string' } },
      steps: [{ set: 'state.cards', to: "=[{id: input.id, ref: input.id, title: input.title, column: 'todo', note: '', flagged: false}] + state.cards" }],
    },
    removeCard: { description: 'Take a card off the board.', input: { id: which }, steps: [{ set: 'state.cards', to: '=state.cards.filter(c, c.id != input.id)' }] },
    openInbox: { description: 'Open the inbox.', input: {}, steps: [{ set: 'state.sorting', to: true }] },
    closeInbox: { description: 'Close the inbox.', input: {}, steps: [{ set: 'state.sorting', to: false }] },
  },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          title: 'Task board',
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:text', props: { style: 'caption', value: "=`Moved ${state.moves} times. Picked ${state.picked == '' ? 'nothing' : state.picked}.`" } },
              { control: 'core:button', props: { label: 'Sort the inbox', emphasis: 'low' }, on: { press: { run: 'openInbox' } } },
              {
                control: 'core:grid',
                props: { columns: 4 },
                children: [
                  {
                    control: 'core:list',
                    each: { as: 'col', in: 'state.columns', key: 'col.id' },
                    props: { label: '=col.label', moveGroup: 'tasks', itemKey: 'ref', empty: 'Nothing here yet.', items: '=state.cards.filter(c, c.column == col.id)' },
                    on: { select: { run: 'pick', with: { id: '=event.item.id' } }, move: { run: 'moveCard', with: { id: '=event.item.id', column: '=col.id' } } },
                    slots: {
                      item: {
                        control: 'core:stack',
                        props: { gap: 'small' },
                        children: [
                          { control: 'core:text', props: { style: 'emphasis', value: '=item.title' } },
                          { control: 'core:text', when: "item.note != ''", props: { style: 'caption', value: '=item.note' } },
                          { control: 'core:button', on: { press: { run: 'flag', with: { id: '=item.id' } } }, props: { label: "=item.flagged ? 'Flagged' : 'Flag'", icon: 'star', emphasis: 'low' } },
                        ],
                      },
                    },
                  },
                ],
              },
              {
                control: 'core:dialog',
                props: { open: '=state.sorting', title: 'Sort the inbox' },
                on: { dismiss: { run: 'closeInbox' } },
                children: [
                  { control: 'core:grid', props: { columns: 2 }, children: [list('Inbox', 'inbox'), list('Later', 'later')] },
                  { control: 'core:button', props: { label: 'Close' }, on: { press: { run: 'closeInbox' } } },
                ],
              },
            ],
          },
        },
      },
    },
  },
});

const item = { type: 'object', additionalProperties: false, required: ['id', 'title'], properties: { id: { type: 'string' }, title: { type: 'string' } } };

export const PLAN_BOARD: Record<string, unknown> = copy({
  oad: '0.2',
  id: 'com.example.sprint-plan',
  version: '1.0.0',
  meta: { name: 'Sprint plan', description: 'A backlog and a sprint, whose items are numbered apart.', icon: 'dashboard' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  types: { Item: item },
  state: {
    backlog: { type: 'Item[]', description: 'Items not planned yet.', initial: [{ id: '1', title: 'Backlog one' }, { id: '2', title: 'Backlog two' }] },
    sprint: { type: 'Item[]', description: 'Items planned for this sprint.', initial: [{ id: '1', title: 'Sprint one' }, { id: '3', title: 'Sprint three' }] },
    moves: { type: 'integer', description: 'How many moves the app carried out.', initial: 0 },
  },
  actions: {
    toSprint: {
      description: 'Plan a backlog item for the sprint. It takes a number of the sprint.',
      input: { id: which },
      steps: [
        { set: 'state.sprint', to: "=state.sprint + state.backlog.filter(b, b.id == input.id).map(b, {id: `s${b.id}`, title: b.title})" },
        { set: 'state.backlog', to: '=state.backlog.filter(b, b.id != input.id)' },
        { set: 'state.moves', to: '=state.moves + 1' },
      ],
    },
    toBacklog: {
      description: 'Send a sprint item back to the backlog. It takes a number of the backlog.',
      input: { id: which },
      steps: [
        { set: 'state.backlog', to: "=state.backlog + state.sprint.filter(s, s.id == input.id).map(s, {id: `b${s.id}`, title: s.title})" },
        { set: 'state.sprint', to: '=state.sprint.filter(s, s.id != input.id)' },
        { set: 'state.moves', to: '=state.moves + 1' },
      ],
    },
  },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          title: 'Sprint plan',
          body: {
            control: 'core:grid',
            props: { columns: 2 },
            children: [
              {
                control: 'core:list',
                props: { label: 'Backlog', moveGroup: 'plan', items: '=state.backlog' },
                on: { move: { run: 'toBacklog', with: { id: '=event.item.id' } } },
                slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
              },
              {
                control: 'core:list',
                props: { label: 'Sprint', moveGroup: 'plan', items: '=state.sprint' },
                on: { move: { run: 'toSprint', with: { id: '=event.item.id' } } },
                slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
              },
            ],
          },
        },
      },
    },
  },
});
