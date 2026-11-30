/**
 * Lists a person puts in order, as an app writes them, for the tests of
 * ordering items through the lists themselves under the real runtime.
 *
 * - `GOALS`: "Priorities", one `reorderable` list of five goals with no
 *   move group, each a title, a note and a Star button, handled by an
 *   action that keeps the order `move` gives and refuses while the list is
 *   locked; and "Pinned", a reorderable list whose second item has no key
 *   of its own and is held in place.
 * - `ORDER_BOARD`: four lists of one move group: "Ideas", "Doing" and an
 *   empty "Later" a person orders, and "Review", which they do not. A move
 *   onto an ordered list changes the card's status and then keeps the order
 *   (the two steps the guide teaches); a move onto "Review" changes the
 *   status alone.
 */

/** A copy with nothing shared, as a document read from a file. */
const copy = (doc: Record<string, unknown>): Record<string, unknown> => JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;

const goal = (id: string, title: string, note: string): Record<string, unknown> => ({ id, title, note, starred: false });

export const GOAL_TITLES = ['Plan the launch', 'Hire a designer', 'Write the handbook', 'Move the servers', 'Close the books'];

const head = (id: string, name: string): Record<string, unknown> => ({
  oad: '0.2',
  id,
  version: '1.0.0',
  meta: { name, description: 'Items a person puts in an order of their own.', icon: 'list' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
});

export const GOALS: Record<string, unknown> = copy({
  ...head('com.example.goals', 'Goals'),
  types: {
    Goal: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'title', 'note', 'starred'],
      properties: { id: { type: 'string' }, title: { type: 'string' }, note: { type: 'string' }, starred: { type: 'boolean' } },
    },
    Pin: { type: 'object', additionalProperties: false, required: ['title'], properties: { ref: { type: 'string' }, title: { type: 'string' } } },
  },
  state: {
    goals: {
      type: 'Goal[]',
      key: 'id',
      conflict: 'merge',
      description: 'The goals, in the order a person keeps them.',
      initial: [
        goal('g1', GOAL_TITLES[0] as string, 'Dates, people and the first message.'),
        goal('g2', GOAL_TITLES[1] as string, 'Someone for the new screens.'),
        goal('g3', GOAL_TITLES[2] as string, 'How the team works, in one place.'),
        goal('g4', GOAL_TITLES[3] as string, 'To the new data center.'),
        goal('g5', GOAL_TITLES[4] as string, 'The year ends in December.'),
      ],
    },
    pins: {
      type: 'Pin[]',
      description: 'Notes pinned in an order, one of them held in place.',
      initial: [{ ref: 'p1', title: 'Read me first' }, { title: 'House rules' }, { ref: 'p3', title: 'Lunch menu' }, { ref: 'p4', title: 'Parking' }],
    },
    locked: { type: 'boolean', description: 'Whether the order of the goals may change.', initial: false },
    moves: { type: 'integer', description: 'How many moves the app carried out.', initial: 0 },
    picked: { type: 'string', description: 'The goal picked last.', initial: '' },
    stars: { type: 'integer', description: 'How many times a Star button was pressed.', initial: 0 },
  },
  actions: {
    order: {
      description: 'Keep the goals in the order a person gave them.',
      input: { order: { type: 'any', description: 'The keys of the goals in their new order.' } },
      require: [{ message: 'The list is locked. Unlock it to change the order.', that: '!state.locked' }],
      steps: [
        { set: 'state.goals', to: '=state.goals.sortBy(g, indexOf(input.order, g.id))' },
        { set: 'state.moves', to: '=state.moves + 1' },
      ],
    },
    orderPins: {
      description: 'Keep the pins in the order a person gave them.',
      input: { index: { type: 'integer', description: 'Where the pin goes.' }, title: { type: 'string', description: 'The pin moved.' } },
      steps: [
        { set: 'state.pins', to: '=state.pins.filter(p, p.title != input.title).slice(0, input.index) + state.pins.filter(p, p.title == input.title) + state.pins.filter(p, p.title != input.title).slice(input.index)' },
        { set: 'state.moves', to: '=state.moves + 1' },
      ],
    },
    pick: { description: 'Pick a goal.', input: { id: { type: 'string', description: 'Which goal.' } }, steps: [{ set: 'state.picked', to: '=input.id' }] },
    star: { description: 'Star a goal.', input: { id: { type: 'string', description: 'Which goal.' } }, steps: [{ set: 'state.stars', to: '=state.stars + 1' }] },
    lock: { description: 'Lock or unlock the order.', input: { on: { type: 'boolean', description: 'Locked or not.' } }, steps: [{ set: 'state.locked', to: '=input.on' }] },
    addGoal: {
      description: 'Add a goal at the top.',
      input: { id: { type: 'string', description: 'Its key.' }, title: { type: 'string', description: 'Its title.' } },
      steps: [{ set: 'state.goals', to: "=[{id: input.id, title: input.title, note: '', starred: false}] + state.goals" }],
    },
    shuffle: { description: 'Turn the order of the goals round.', input: {}, steps: [{ set: 'state.goals', to: '=state.goals.reverse()' }] },
  },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          title: 'Goals',
          body: {
            control: 'core:grid',
            props: { columns: 2 },
            children: [
              {
                control: 'core:list',
                props: { label: 'Priorities', reorderable: true, items: '=state.goals' },
                on: { move: { run: 'order', with: { order: '=event.order' } }, select: { run: 'pick', with: { id: '=event.item.id' } } },
                slots: {
                  item: {
                    control: 'core:stack',
                    props: { gap: 'small' },
                    children: [
                      { control: 'core:text', props: { style: 'emphasis', value: '=item.title' } },
                      { control: 'core:text', props: { style: 'caption', value: '=item.note' } },
                      { control: 'core:button', on: { press: { run: 'star', with: { id: '=item.id' } } }, props: { label: 'Star', icon: 'star', emphasis: 'low' } },
                    ],
                  },
                },
              },
              {
                control: 'core:list',
                props: { label: 'Pinned', reorderable: true, itemKey: 'ref', items: '=state.pins' },
                on: { move: { run: 'orderPins', with: { index: '=event.index', title: '=event.item.title' } } },
                slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
              },
            ],
          },
        },
      },
    },
  },
});

const card = (id: string, title: string, status: string): Record<string, unknown> => ({ id, title, status });

const column = (label: string, status: string, ordered: boolean): Record<string, unknown> => ({
  control: 'core:list',
  props: { label, moveGroup: 'work', ...(ordered ? { reorderable: true } : {}), empty: 'Nothing here yet.', items: `=state.cards.filter(c, c.status == '${status}')` },
  on: {
    move: ordered
      ? [
          { patch: 'state.cards', where: 'item.id == event.item.id', with: { status: status } },
          { set: 'state.cards', to: '=state.cards.sortBy(c, indexOf(event.order, c.id))' },
          { set: 'state.moves', to: '=state.moves + 1' },
        ]
      : [
          { patch: 'state.cards', where: 'item.id == event.item.id', with: { status: status } },
          { set: 'state.moves', to: '=state.moves + 1' },
        ],
  },
  slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
});

export const ORDER_BOARD: Record<string, unknown> = copy({
  ...head('com.example.order-board', 'Order board'),
  types: {
    Card: { type: 'object', additionalProperties: false, required: ['id', 'title', 'status'], properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } } },
  },
  state: {
    cards: {
      type: 'Card[]',
      key: 'id',
      conflict: 'merge',
      description: 'Every card, in the order a person keeps them.',
      initial: [
        card('i1', 'Dark mode', 'ideas'),
        card('i2', 'Offline notes', 'ideas'),
        card('i3', 'Shared folders', 'ideas'),
        card('d1', 'Faster search', 'doing'),
        card('d2', 'New sign-in', 'doing'),
        card('r1', 'Export to PDF', 'review'),
        card('r2', 'Calendar view', 'review'),
      ],
    },
    moves: { type: 'integer', description: 'How many moves the app carried out.', initial: 0 },
  },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          title: 'Order board',
          body: {
            control: 'core:grid',
            props: { columns: 4 },
            children: [column('Ideas', 'ideas', true), column('Doing', 'doing', true), column('Review', 'review', false), column('Later', 'later', true)],
          },
        },
      },
    },
  },
});
