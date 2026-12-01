/**
 * A board of four lists for the tests of moving items: cards of different
 * heights, a button inside each card, one list that starts empty and one
 * long enough to scroll, an action that puts a card at a position in a
 * list, and actions that change what is drawn on demand (a card or a list
 * taken away, or the same board drawn again).
 */

const card = (id: string, title: string, column: string, note = '', flagged = false): Record<string, unknown> => ({ id, title, column, note, flagged });

export const BOARD_CARDS = [
  card('c1', 'Write the release notes', 'ideas', 'Cover the new export formats and the faster search.'),
  card('c2', 'Pick a date for the beta', 'ideas'),
  card('c3', 'Ask the support team which questions come up most often after an update, and turn the answers into a short guide', 'ideas', 'Due before the beta opens.', true),
  card('c4', 'Fix the slow first load', 'doing', 'Most of the time goes into reading the settings file twice.'),
  card('c5', 'Translate the sign-in page', 'doing'),
  ...Array.from({ length: 14 }, (_, i) =>
    card(`s${i + 1}`, ['Remove the old importer', 'Round the totals in reports', 'Keep the last filter', 'Show the week number', 'Shorter error messages', 'Faster thumbnails', 'Dark icons in menus', 'Remember the window size', 'Sort by due date', 'Print the whole board', 'Undo a deleted card', 'Search inside notes', 'Pin a list to the top', 'Mark a card as blocked'][i] as string, 'shipped', i % 3 === 0 ? 'Shipped in the spring update.' : ''),
  ),
];

export const BOARD_COLUMNS = [
  { id: 'ideas', label: 'Ideas' },
  { id: 'doing', label: 'Doing' },
  { id: 'review', label: 'Review' },
  { id: 'shipped', label: 'Shipped' },
];

const which = { description: 'Which card.', type: 'string' };
// The document is copied whole, so that the pieces used twice are not shared.
const exists = { message: 'That card is not on the board.', that: 'state.cards.exists(c, c.id == input.id)' };

export const BOARD: Record<string, unknown> = JSON.parse(
  JSON.stringify({
  oad: '0.2',
  id: 'com.example.release-board',
  version: '1.0.0',
  meta: { name: 'Release board', description: 'The cards of the next release, from the first idea to shipped.', icon: 'dashboard' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  types: {
    Card: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'title', 'column', 'note', 'flagged'],
      properties: { id: { type: 'string' }, title: { type: 'string' }, column: { type: 'string' }, note: { type: 'string' }, flagged: { type: 'boolean' } },
    },
    Column: { type: 'object', additionalProperties: false, required: ['id', 'label'], properties: { id: { type: 'string' }, label: { type: 'string' } } },
  },
  state: {
    cards: { type: 'Card[]', key: 'id', conflict: 'merge', description: 'Every card on the board.', initial: BOARD_CARDS },
    columns: { type: 'Column[]', key: 'id', conflict: 'merge', description: 'The lists of the board, in order.', initial: BOARD_COLUMNS },
    picked: { type: 'string', description: 'The card picked last.', initial: '' },
    round: { type: 'integer', description: 'How many times the board was drawn again on demand.', initial: 0 },
  },
  actions: {
    moveCard: {
      description: 'Move a card to another list.',
      input: { id: which, column: { description: 'The list to move it to.', type: 'string' } },
      require: [exists],
      steps: [{ set: 'state.cards[id=input.id].column', to: '=input.column' }],
    },
    placeCard: {
      description: 'Put a card in a list at a position, counted from 0 among the cards of that list without it.',
      input: { id: which, column: { description: 'The list to put it in.', type: 'string' }, index: { description: 'Its position there.', type: 'integer' } },
      require: [exists],
      steps: [
        {
          set: 'state.cards',
          to: '=let(col, state.cards.filter(c, c.column == input.column && c.id != input.id), state.cards.filter(c, c.column != input.column && c.id != input.id) + slice(col, 0, input.index) + state.cards.filter(c, c.id == input.id).map(c, {id: c.id, title: c.title, column: input.column, note: c.note, flagged: c.flagged}) + slice(col, input.index))',
        },
      ],
    },
    flag: { description: 'Flag a card, or take its flag away.', input: { id: which }, require: [exists], steps: [{ set: 'state.cards[id=input.id].flagged', to: '=!state.cards.find(c, c.id == input.id).flagged' }] },
    pick: { description: 'Pick a card.', input: { id: which }, steps: [{ set: 'state.picked', to: '=input.id' }] },
    removeCard: { description: 'Take a card off the board.', input: { id: which }, steps: [{ set: 'state.cards', to: '=state.cards.filter(c, c.id != input.id)' }] },
    removeColumn: { description: 'Take a list off the board.', input: { id: { description: 'Which list.', type: 'string' } }, steps: [{ set: 'state.columns', to: '=state.columns.filter(c, c.id != input.id)' }] },
    redraw: { description: 'Draw the board again.', input: {}, steps: [{ set: 'state.round', to: '=state.round + 1' }] },
    lastColumn: { description: 'Put a list at the end of the board.', input: { id: { description: 'Which list.', type: 'string' } }, steps: [{ set: 'state.columns', to: '=state.columns.filter(c, c.id != input.id) + state.columns.filter(c, c.id == input.id)' }] },
  },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          title: 'Release board',
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:text', props: { style: 'caption', value: "=state.picked == '' ? 'No card picked yet.' : `Picked ${state.picked}, round ${state.round}.`" } },
              {
                control: 'core:grid',
                props: { columns: 4 },
                children: [
                  {
                    control: 'core:group',
                    each: { as: 'col', in: 'state.columns', key: 'col.id' },
                    props: { title: '=col.label' },
                    children: [
                      {
                        control: 'core:list',
                        on: { select: { run: 'pick', with: { id: '=event.item.id' } } },
                        props: { label: '=col.label', empty: 'Nothing here yet.', items: '=state.cards.filter(c, c.column == col.id)' },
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
                ],
              },
            ],
          },
        },
      },
    },
  },
}),
);
